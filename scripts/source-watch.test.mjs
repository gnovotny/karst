// `karst-source start --watch`: the change
// classifier on fixture input sets, and the supervisor's swap and restart paths against a fake
// `start` child, generator worker and swap build. The real sides are `tools/source-watch/child.mjs`,
// `tools/source-watch/generator-worker.mjs`, `tools/source-watch/swap-build.mjs`,
// `tools/source-watch/input-sets.mjs` and `tools/source-watch/units.mjs`; `tools/karst-source.mjs`
// starts the supervisor.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  classifyChange,
  generatorsFor,
  promptSourcePath,
} from "../tools/source-watch/classify.mjs";
import { runningPiTurns, watchPiTurns } from "../tools/source-watch/child.mjs";
import { runSteps } from "../tools/source-watch/schedule.mjs";
import {
  STEP_RECORD_ENV,
  basisChange,
  basisTouched,
  probe,
  readStepRecord,
  stepBasis,
} from "../tools/source-watch/step-inputs.mjs";
import {
  Supervisor,
  acquireLock,
  generatorWorker,
  lockHolder,
  processIdentity,
  watchDirectories,
} from "../tools/source-watch/supervisor.mjs";

const LISTS = {
  units: {
    "export-karst-helm": [
      "packages/helm/src/panel/tool-card.tsx",
      "packages/helm/src/panel/composer.tsx",
      "packages/helm/src/view.ts",
      "packages/helm/src/protocol.ts",
      "packages/crypto/src/canonical.ts",
      "packages/chat/src/chat.tsx",
    ],
    "export-karst-helm-panel": ["packages/helm/src/panel/helm-panel.tsx"],
    // Helm's chat shims are keyed on the chat sources `karst/chat` bundles.
    "export-karst-chat": ["packages/chat/src/chat.tsx", "packages/karst/src/exports/chat/index.ts"],
    "export-karst-catalog": [
      "packages/catalog/src/solid/ui/button.tsx",
      "packages/catalog/src/component-classes.gen.ts",
      "packages/style-engine/src/catalog-style-contract.gen.ts",
    ],
    "export-karst-catalog-server": ["packages/catalog/src/solid/ui/button.tsx"],
    executables: [
      "packages/crypto/src/canonical.ts",
      "packages/style-engine/src/catalog-style-contract.gen.ts",
    ],
    declarations: ["packages/catalog/src/solid/ui/button.tsx", "packages/db/src/index.ts"],
  },
  missing: [],
  service: ["packages/catalog/src/templates/tables.gen.ts"],
  shell: ["packages/browser-shell/src/entry.ts"],
  tooling: ["packages/browser-shell/build.mjs"],
  generators: {
    catalog: ["scripts/gen-catalog-style.mts", "packages/style-engine/src/oxide-scanner.ts"],
    ui: ["scripts/gen-ui-style.mts"],
  },
};
const PROMPT_MODULE = "packages/authoring-surface/src/prompt-fragments.gen.ts";
const LOADED = [
  "packages/helm/src/protocol.ts",
  PROMPT_MODULE,
  "packages/catalog/src/knowledge.ts",
  "packages/catalog/src/component-classes.gen.ts",
];

function fixtureSets(ssr = false) {
  return {
    known: true,
    loaded: new Set(LOADED),
    units: new Map(Object.entries(LISTS.units).map(([unit, inputs]) => [unit, new Set(inputs)])),
    shell: new Set(LISTS.shell),
    tooling: new Set(LISTS.tooling),
    generators: {
      catalog: new Set(LISTS.generators.catalog),
      ui: new Set(LISTS.generators.ui),
    },
    ssr,
  };
}

test("the classifier sorts changes by what runs from them", () => {
  const sets = fixtureSets();
  const sorted = (path, current = sets) => {
    const { outcome, consumer } = classifyChange(path, current);
    return `${outcome}${consumer === null ? "" : `:${consumer}`}`;
  };
  // Browser-side Helm and catalog code is a swap.
  assert.equal(sorted("packages/helm/src/panel/tool-card.tsx"), "swap:helm");
  assert.equal(sorted("packages/helm/src/panel/helm-panel.tsx"), "swap:helm");
  assert.equal(sorted("packages/catalog/src/solid/ui/button.tsx"), "swap:catalog");
  // Chat source restarts: the swap rebuilds Helm, not the `karst/chat` copy Helm reads.
  assert.equal(sorted("packages/chat/src/chat.tsx"), "restart:export");
  // A swap input the service also loads restarts; a G2 session value does not.
  assert.equal(sorted("packages/helm/src/protocol.ts"), "restart:service");
  assert.equal(sorted("packages/catalog/src/component-classes.gen.ts"), "swap:session-value");
  // The style contract's copies in the agent bundles (`executables`) do not decide what is served.
  assert.equal(
    sorted("packages/style-engine/src/catalog-style-contract.gen.ts"),
    "swap:session-value",
  );
  assert.equal(sorted("packages/crypto/src/canonical.ts"), "restart:child-process");
  // The SSR export restarts only with delivery.ssr on.
  assert.equal(
    sorted("packages/catalog/src/solid/ui/button.tsx", fixtureSets(true)),
    "restart:ssr",
  );
  // The declaration emit restarts files no swap rebuilds; a swap reruns it for the rest.
  assert.equal(sorted("packages/db/src/index.ts"), "restart:declarations");
  // Generator inputs: the trees the generators read, their own modules, the UI stylesheet.
  assert.equal(sorted("packages/catalog/src/solid/ui/button.catalog.ts"), "swap:generator");
  assert.equal(sorted("packages/catalog/src/theme.css"), "swap:generator");
  assert.equal(sorted("packages/style-engine/src/oxide-scanner.ts"), "swap:generator");
  assert.equal(sorted("packages/helm/src/ui-style.gen.css"), "swap:generator");
  // Shell bundles, the runtime build, the kernel and workspace files restart.
  assert.equal(sorted("packages/browser-shell/src/entry.ts"), "restart:browser-shell");
  assert.equal(sorted("packages/browser-shell/build.mjs"), "restart:build-tooling");
  assert.equal(sorted("scripts/gen-anything.mjs"), "restart:build-tooling");
  assert.equal(sorted("packages/karst/scripts/assemble-release.mjs"), "restart:build-tooling");
  assert.equal(sorted("packages/solid-kernel/solid/src/index.ts"), "restart:runtime");
  for (const path of [
    "packages/helm/package.json",
    "tsconfig.base.json",
    "packages/db/tsconfig.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
  ]) {
    assert.equal(sorted(path), "restart:workspace", path);
  }
  // Tests, docs, installs, outputs, build state and files nothing records are ignored.
  for (const path of [
    "scripts/source-watch.test.mjs",
    "packages/helm/test/panel.test.ts",
    "packages/helm/src/panel/x.test.tsx",
    "docs/guides/x.md",
    "node_modules/esbuild/package.json",
    "packages/helm/node_modules/a/package.json",
    "packages/helm/dist/index.js",
    "packages/catalog/tsconfig.tsbuildinfo",
    ".karst/source-build-cache/x/record.json",
    "packages/catalog/README.md",
    "packages/unrelated/src/a.ts",
    // A generator's temporary output and editor files are no generator input.
    "packages/catalog/src/templates/.tables.gen.ts.tmp-4242",
    "packages/helm/src/.ui-style.gen.css.tmp-17",
    "packages/catalog/src/solid/ui/.button.tsx.swp",
    "packages/helm/src/panel/tool-card.tsx~",
    "packages/catalog/src/solid/ui/button.d.ts",
  ]) {
    assert.equal(sorted(path), "ignore", path);
  }
});

test("a change needs the generators that read it", () => {
  const sets = fixtureSets();
  assert.equal(generatorsFor(["packages/helm/src/panel/tool-card.tsx"], sets), "ui");
  assert.equal(generatorsFor(["packages/chat/src/transcript.tsx"], sets), "ui");
  assert.equal(
    generatorsFor(
      ["packages/helm/src/panel/tool-card.tsx", "packages/catalog/src/solid/ui/button.tsx"],
      sets,
    ),
    "catalog",
  );
  assert.equal(generatorsFor(["scripts/gen-ui-style.mts"], sets), "ui");
  assert.equal(generatorsFor(["packages/style-engine/src/oxide-scanner.ts"], sets), "catalog");
  assert.equal(
    generatorsFor(
      [
        "packages/helm/src/protocol.ts",
        "packages/catalog/README.md",
        "packages/catalog/test/a.test.ts",
      ],
      sets,
    ),
    undefined,
  );
});

async function until(condition, what) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

/**
 * A supervisor over fakes: `children` are the `start` children it started, `generators` the
 * generator runs (`[kind, dirty]`), `builds` the swap build requests, `swaps` the swap messages sent
 * to a child. `writes[kind]` lists the `[path, bytes, how?]` a generator run writes (`null`
 * bytes: deleted; how "once": only in the next run; "silent": in the next run, unseen by the watcher); `buildResults`, `swapResults` and `generatorCodes` answer in
 * order, then default to success. `readyChildren: false` makes children exit before they are ready.
 * `promptWrites` answers the prompt generator's runs (`promptRuns`) in order: the module it wrote,
 * then null (current).
 */
function fakeSupervisor() {
  const state = {
    lines: [],
    children: [],
    generators: [],
    builds: [],
    swaps: [],
    removed: [],
    copied: [],
    events: [],
    writes: { ui: [], catalog: [] },
    generatorCodes: [],
    busyAnswers: [],
    promptRuns: 0,
    promptWrites: [],
    buildResults: [],
    swapResults: [],
    readyChildren: true,
    serving: null,
    files: new Map([
      ["packages/helm/src/ui-style.gen.css", "css-0"],
      ["packages/catalog/src/component-classes.gen.ts", "classes-0"],
      ["packages/catalog/src/templates/tables.gen.ts", "tables-0"],
    ]),
  };
  let onPath;
  let overlays = 0;
  const deps = {
    lock: () => () => {
      state.unlocked = true;
    },
    startChild(devArgs) {
      const child = new EventEmitter();
      child.devArgs = devArgs;
      child.connected = true;
      child.signals = [];
      const exit = (code) => {
        child.connected = false;
        setImmediate(() => child.emit("exit", code, null));
      };
      child.send = (message) => {
        if (message.type === "busy?") {
          const answer = state.busyAnswers.shift() ?? { delivery: false, piTurns: 0 };
          setImmediate(() => child.emit("message", { type: "busy", id: message.id, ...answer }));
        } else if (message.type === "swap") {
          state.swaps.push(message);
          const answer = state.swapResults.shift() ?? {
            outcome: "accepted",
            acceptedRevisionId: `apr2_b3:${String(state.swaps.length)}`,
            libraries: ["helm"],
          };
          if (answer.outcome === "accepted") state.serving = message.overlayRoot;
          setImmediate(() =>
            child.emit("message", {
              type: "swapped",
              id: message.id,
              result: { ...answer, servingOverlayRoot: state.serving },
            }),
          );
        }
      };
      child.kill = (signal) => {
        child.signals.push(signal);
        exit(0);
      };
      child.crash = () => exit(1);
      setImmediate(() => {
        if (!state.readyChildren) return exit(1);
        child.emit("message", { type: "loaded", files: LOADED });
        child.emit("message", { type: "prepared", root: "/runtime" });
        child.emit("message", { type: "ready", ssr: false });
      });
      state.children.push(child);
      state.serving = null;
      return child;
    },
    killGroup() {},
    readInputSets: async (runtimeRoot) => {
      assert.equal(runtimeRoot, "/runtime");
      return LISTS;
    },
    readUnits: async () => {
      state.unitReads = (state.unitReads ?? 0) + 1;
      return LISTS.units;
    },
    startGenerators() {
      state.generatorsStarted = true;
    },
    async runGenerator(kind, dirty, { fresh }) {
      state.generators.push([kind, dirty, fresh]);
      state.events.push(`run ${kind}`);
      // The generator rewrites its outputs; the watcher sees each write ("silent": not yet).
      for (const [path, bytes, how] of state.writes[kind]) {
        if (bytes === null) state.files.delete(path);
        else state.files.set(path, bytes);
        if (how !== "silent") onPath(path);
      }
      state.writes[kind] = state.writes[kind].filter(
        ([, , how]) => how !== "once" && how !== "silent",
      );
      return { code: state.generatorCodes.shift() ?? 0, skipped: false };
    },
    noteChanges(paths) {
      for (const path of paths) state.events.push(`noted ${path}`);
    },
    generatedFiles: () => new Set([...state.files.keys()].filter((path) => path.includes(".gen."))),
    async buildSwap(request) {
      state.builds.push(request);
      return (
        state.buildResults.shift() ?? {
          ok: true,
          inputsChanged: [],
          declarationsChanged: [],
          ...(request.values ? { catalogValues: { componentClasses: {} } } : {}),
        }
      );
    },
    async copyUiStylesheet(overlayRoot) {
      state.copied.push(overlayRoot);
    },
    stopProcesses() {
      state.processesStopped = true;
    },
    overlays: {
      declarationState: "/overlays/declaration-check",
      create: async () => `/overlays/${String(++overlays)}`,
      remove: async (path) => {
        state.removed.push(path);
      },
      removeAll: async () => {
        state.removed.push("all");
      },
      sweep: async () => {},
    },
    watch(listener) {
      onPath = listener;
      return { close() {} };
    },
    async generatePrompts() {
      state.promptRuns += 1;
      const written = state.promptWrites.shift() ?? null;
      if (written !== null) state.files.set(written, `prompts-${String(state.promptRuns)}`);
      return written;
    },
    hash: async (path) => state.files.get(path) ?? null,
    now: () => performance.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    out: (line) => state.lines.push(line),
  };
  const supervisor = new Supervisor({ devArgs: ["--port", "4000"], deps });
  const ready = async () => {
    await supervisor.start();
    await until(() => supervisor.inputSets.known, "the first child's input sets");
  };
  return { supervisor, state, ready, change: (path) => onPath(path) };
}

const kinds = (state) => state.generators.map(([kind]) => kind);

test("a restart waits for Pi and a delivery, and replaces the child", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  assert.deepEqual(state.children[0].devArgs, ["--port", "4000"]);
  assert.equal(state.generatorsStarted, true);
  // The service's import closure counts as loaded before the service loads it.
  assert.equal(
    supervisor.inputSets.loaded.has("packages/catalog/src/templates/tables.gen.ts"),
    true,
  );

  state.busyAnswers = [
    { delivery: false, piTurns: 1 },
    { delivery: true, piTurns: 0 },
  ];
  change("packages/helm/src/protocol.ts");
  await until(
    () =>
      state.children.length === 2 &&
      supervisor.inputSets.known &&
      state.lines.includes("idle; restarting"),
    "the restart",
  );
  assert.ok(
    state.lines.includes(
      "KST_RESTART_STARTED restart started: packages/helm/src/protocol.ts (loaded by the service)",
    ),
    state.lines.join("\n"),
  );
  assert.ok(state.lines.includes("waiting up to 30 s for 1 browser Pi turn before restarting"));
  assert.ok(state.lines.includes("waiting up to 30 s for a delivery in flight before restarting"));
  assert.deepEqual(state.generators, []);
  assert.deepEqual(state.children[0].signals, ["SIGTERM"]);

  // An ignored file restarts nothing; the watcher's own code says how to run it.
  change("docs/guides/notes.md");
  change("tools/source-watch/supervisor.mjs");
  await settle();
  assert.ok(
    state.lines.some((line) =>
      line.startsWith("tools/source-watch/supervisor.mjs is the watcher's own code"),
    ),
  );

  // A failed generator keeps the running child and reports KST_SWAP_BUILD_FAILED.
  const children = state.children.length;
  state.generatorCodes = [1];
  change("packages/browser-shell/src/entry.ts");
  change("packages/helm/src/panel/tool-card.tsx");
  await until(
    () => state.lines.some((line) => line.startsWith("KST_SWAP_BUILD_FAILED")),
    "the generator failure",
  );
  assert.ok(
    state.lines.some(
      (line) =>
        line.startsWith(
          "KST_SWAP_BUILD_FAILED swap build failed (generator): packages/helm/src/panel/tool-card.tsx:",
        ) && line.includes("repair fix-build"),
    ),
    state.lines.join("\n"),
  );
  assert.equal(state.children.length, children);

  await supervisor.stop();
  assert.equal(await supervisor.stopped, 0);
  assert.equal(state.processesStopped, true);
  assert.equal(state.unlocked, true);
  assert.ok(state.removed.includes("all"));
});

test("a prompt edit regenerates its module and restarts once, through it", async () => {
  assert.equal(promptSourcePath("packages/authoring-surface/prompts/core.md"), true);
  assert.equal(
    promptSourcePath("packages/authoring-surface/prompts/variants/terse/prompt.md"),
    true,
  );
  assert.equal(promptSourcePath("packages/authoring-surface/prompts/rendered/standard.md"), false);
  assert.equal(
    promptSourcePath("packages/authoring-surface/prompts/rendered/variants/standard--no-client.md"),
    false,
  );
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();

  // An edit that leaves the module unchanged (a comment) restarts nothing.
  change("packages/authoring-surface/prompts/core.md");
  await until(() => state.promptRuns === 1, "the prompt generator");
  await settle();
  assert.equal(state.children.length, 1);

  // A changed module restarts once; the module's own watch event is no second change.
  state.promptWrites = [PROMPT_MODULE];
  change("packages/authoring-surface/prompts/tools.md");
  await until(
    () => state.children.length === 2 && supervisor.inputSets.known,
    "the prompt restart",
  );
  assert.ok(
    state.lines.some((line) =>
      line.startsWith(
        `KST_RESTART_STARTED restart started: ${PROMPT_MODULE} (loaded by the service)`,
      ),
    ),
    state.lines.join("\n"),
  );
  change(PROMPT_MODULE);
  await settle();
  assert.equal(state.children.length, 2);

  // A render is not a prompt source.
  change("packages/authoring-surface/prompts/rendered/standard.md");
  await settle();
  assert.equal(state.promptRuns, 2);
  assert.equal(state.children.length, 2);

  // A variant is: its edit regenerates the module.
  change("packages/authoring-surface/prompts/variants/terse/prompt.md");
  await until(() => state.promptRuns === 3, "the prompt generator for a variant");
  await settle();
  assert.equal(state.children.length, 2);

  await supervisor.stop();
});

test("a swap builds beside the UI stylesheet generator and the child adopts the overlay", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  state.writes.ui = [["packages/helm/src/ui-style.gen.css", "css-1"]];
  change("packages/helm/src/panel/tool-card.tsx");
  await until(() => state.lines.some((line) => line.startsWith("swap accepted")), "the Helm swap");
  assert.deepEqual(kinds(state), ["ui"]);
  assert.deepEqual(state.generators[0][1], ["packages/helm/src/panel/tool-card.tsx"]);
  assert.equal(state.builds.length, 1);
  assert.equal(state.builds[0].declarations, false);
  assert.equal(state.builds[0].values, false);
  assert.equal(state.builds[0].runtimeRoot, "/runtime");
  assert.ok(Object.hasOwn(state.builds[0].snapshot, "packages/helm/src/panel/tool-card.tsx"));
  assert.ok(!Object.hasOwn(state.builds[0].snapshot, "packages/helm/src/ui-style.gen.css"));
  assert.deepEqual(state.copied, ["/overlays/1"]);
  assert.deepEqual(
    state.swaps.map(({ overlayRoot, catalogValues }) => ({ overlayRoot, catalogValues })),
    [{ overlayRoot: "/overlays/1", catalogValues: undefined }],
  );
  // The generator's own write is not a new change.
  await settle();
  assert.equal(state.builds.length, 1);

  // A refusal prints the service's diagnostics and keeps the serving overlay.
  state.swapResults = [
    {
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SWAP_ADOPTION_REFUSED",
          fault: "user",
          message: "swap adoption refused: bad",
          repair: { id: "fix-build", params: {} },
        },
      ],
    },
  ];
  change("packages/helm/src/view.ts");
  await until(
    () =>
      state.lines.includes(
        "KST_SWAP_ADOPTION_REFUSED swap adoption refused: bad; repair fix-build",
      ),
    "the refusal",
  );
  assert.ok(!state.removed.includes("/overlays/1"));
  assert.ok(state.removed.includes("/overlays/2"));

  // A changed catalog declaration restarts.
  state.buildResults = [
    { ok: true, inputsChanged: [], declarationsChanged: ["dist/catalog/index.d.ts"] },
  ];
  change("packages/catalog/src/solid/ui/button.tsx");
  await until(
    () => state.children.length === 2 && supervisor.inputSets.known,
    "the declaration restart",
  );
  assert.ok(
    state.lines.includes(
      "KST_RESTART_STARTED restart started: dist/catalog/index.d.ts (the declaration emit; a karst/catalog declaration changed) and 1 more change (packages/catalog/src/solid/ui/button.tsx)",
    ),
    state.lines.join("\n"),
  );
  await supervisor.stop();
});

test("a swap build writes every export in the karst directories its overlay replaces", () => {
  // The service reads `dist/catalog` and `dist/helm` whole from the overlay
  // (`overlaidLibraryFileStore`), so an export the build skips is missing, not stale.
  const checkout = join(dirname(fileURLToPath(import.meta.url)), "..");
  const census = JSON.parse(
    readFileSync(join(checkout, "packages/karst/release-input-census.json"), "utf8"),
  );
  const directories = ["dist/catalog/", "dist/helm/"];
  const outputs = census.projectExports
    .map((row) => row.output)
    .filter((output) => directories.some((directory) => output.startsWith(directory)));
  assert.ok(outputs.includes("dist/catalog/logic.js"), outputs.join(", "));
  const overlayRoot = mkdtempSync(join(tmpdir(), "source-watch-swap-build-"));
  try {
    const run = spawnSync(process.execPath, [join(checkout, "tools/source-watch/swap-build.mjs")], {
      cwd: checkout,
      input: JSON.stringify({
        overlayRoot,
        runtimeRoot: overlayRoot,
        snapshot: {},
        declarations: false,
        values: false,
      }),
      encoding: "utf8",
      timeout: 120_000,
    });
    const result = JSON.parse(run.stdout.trim().split("\n").at(-1));
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(
      outputs.filter((output) => !existsSync(join(overlayRoot, output))),
      [],
    );
  } finally {
    rmSync(overlayRoot, { recursive: true, force: true });
  }
});

test("the swap's declaration check compares only the karst/catalog declarations", () => {
  // `karst/catalog/logic` shares `dist/catalog` but its sources restart, so its declaration
  // is no swap's change.
  const checkout = join(dirname(fileURLToPath(import.meta.url)), "..");
  const root = mkdtempSync(join(tmpdir(), "source-watch-declarations-"));
  try {
    const runtimeRoot = join(root, "runtime");
    mkdirSync(join(runtimeRoot, "package/dist/catalog"), { recursive: true });
    writeFileSync(join(runtimeRoot, "package/dist/catalog/logic.d.ts"), "export {};\n");
    const run = spawnSync(process.execPath, [join(checkout, "tools/source-watch/swap-build.mjs")], {
      cwd: checkout,
      input: JSON.stringify({
        overlayRoot: join(root, "overlay"),
        runtimeRoot,
        snapshot: {},
        declarations: true,
        declarationState: join(root, "declaration-state"),
        values: false,
      }),
      encoding: "utf8",
      timeout: 300_000,
    });
    const result = JSON.parse(run.stdout.trim().split("\n").at(-1));
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(result.declarationsChanged.includes("dist/catalog/index.d.ts"));
    assert.ok(!result.declarationsChanged.includes("dist/catalog/logic.d.ts"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a generator's temporary file is not a new change (review 1)", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  state.writes.catalog = [["packages/catalog/src/templates/.tables.gen.ts.tmp-4242", null]];
  change("packages/catalog/src/solid/ui/button.tsx");
  await until(() => state.swaps.length === 1, "the catalog swap");
  await settle();
  assert.deepEqual(kinds(state), ["catalog"]);
  assert.equal(state.swaps.length, 1);
  assert.equal(supervisor.ownWritesAwaited, 0);
  await supervisor.stop();
});

test("a save during a generator run stays a change (review 2)", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  // A peer saves composer.tsx while the UI stylesheet generator runs.
  state.writes.ui = [
    ["packages/helm/src/ui-style.gen.css", "css-1"],
    ["packages/helm/src/panel/composer.tsx", "peer-edit", "once"],
  ];
  change("packages/helm/src/panel/tool-card.tsx");
  await until(() => state.swaps.length === 1, "the swap");
  // The saved file needs the generator too, and the build covers it.
  assert.deepEqual(kinds(state), ["ui", "ui"]);
  assert.ok(Object.hasOwn(state.builds.at(-1).snapshot, "packages/helm/src/panel/composer.tsx"));
  // Seen again with the same bytes, it is still a change.
  state.writes.ui = [];
  const builds = state.builds.length;
  change("packages/helm/src/panel/composer.tsx");
  await until(() => state.builds.length > builds, "the second build");
  await supervisor.stop();
});

test("a generator that keeps rewriting its own input stops after a bounded number of runs", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  state.writes.ui = [["packages/helm/src/panel/composer.tsx", "same"]];
  change("packages/helm/src/panel/tool-card.tsx");
  await until(
    () => state.lines.some((line) => line.startsWith("KST_SWAP_BUILD_FAILED")),
    "the bounded failure",
  );
  assert.ok(
    state.lines.some((line) => line.includes("kept changing its inputs")),
    state.lines.join("\n"),
  );
  assert.equal(state.swaps.length, 0);
  state.writes.ui = [];
  await supervisor.stop();
});

test("with start not running, any change restarts it (review 3)", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  state.children[0].crash();
  await until(() => state.lines.some((line) => line.startsWith("start exited")), "the exit");
  change("packages/helm/src/panel/tool-card.tsx");
  await until(() => state.children.length === 2, "the restart");
  assert.ok(
    state.lines.includes(
      "KST_RESTART_STARTED restart started: packages/helm/src/panel/tool-card.tsx (start is not running)",
    ),
    state.lines.join("\n"),
  );
  assert.ok(!state.lines.some((line) => line.startsWith("swap skipped")));
  await until(() => supervisor.inputSets.known, "the second child");

  // A child that never got ready leaves no input sets: the next change restarts it too.
  state.readyChildren = false;
  change("packages/helm/src/protocol.ts");
  await until(() => state.children.length === 3, "the failed start");
  await settle();
  state.readyChildren = true;
  change("packages/helm/src/panel/composer.tsx");
  await until(() => state.children.length === 4, "the restart after the failed start");
  await supervisor.stop();
});

test("a deferred swap keeps its overlay and its values stay due (review 4)", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  state.writes.catalog = [["packages/catalog/src/component-classes.gen.ts", "classes-1"]];
  state.swapResults = [{ outcome: "deferred" }];
  change("packages/catalog/src/solid/ui/button.tsx");
  await until(
    () => state.lines.some((line) => line.startsWith("swap deferred")),
    "the deferred swap",
  );
  assert.deepEqual(state.swaps[0].catalogValues, { componentClasses: {} });
  assert.ok(!state.removed.includes("/overlays/1"));
  // The next swap still sends the values; its result replaces the deferred one.
  state.writes.ui = [];
  change("packages/helm/src/view.ts");
  await until(() => state.swaps.length === 2, "the next swap");
  assert.deepEqual(state.swaps[1].catalogValues, { componentClasses: {} });
  assert.ok(state.removed.includes("/overlays/1"));
  assert.ok(!state.removed.includes("/overlays/2"));
  await supervisor.stop();
});

test("a catalog change keeps the declaration check due until a build runs it (review 5)", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  state.buildResults = [
    {
      ok: false,
      phase: "export",
      path: "packages/catalog/src/solid/ui/button.tsx",
      message: 'Expected ")"',
    },
  ];
  change("packages/catalog/src/solid/ui/button.tsx");
  await until(
    () =>
      state.lines.some((line) =>
        line.startsWith(
          "KST_SWAP_BUILD_FAILED swap build failed (export): packages/catalog/src/solid/ui/button.tsx",
        ),
      ),
    "the build failure",
  );
  assert.equal(state.swaps.length, 0);
  assert.equal(state.builds[0].declarations, true);
  // A Helm-only change after the failure still runs the check; once it passed, the next does not.
  change("packages/helm/src/view.ts");
  await until(() => state.swaps.length === 1, "the Helm swap");
  assert.equal(state.builds[1].declarations, true);
  change("packages/helm/src/view.ts");
  await until(() => state.swaps.length === 2, "the second Helm swap");
  assert.equal(state.builds[2].declarations, false);
  await supervisor.stop();
});

test("generators run once per change, not again for a restart or a rebuild (review 6)", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  // A regenerated file the service loads restarts, without running the generators again.
  state.writes.catalog = [["packages/catalog/src/templates/tables.gen.ts", "tables-1", "once"]];
  change("packages/catalog/src/solid/ui/button.tsx");
  await until(
    () => state.children.length === 2 && supervisor.inputSets.known,
    "the regenerated restart",
  );
  assert.ok(
    state.lines.includes(
      "KST_RESTART_STARTED restart started: packages/catalog/src/templates/tables.gen.ts (loaded by the service; regenerated) and 1 more change (packages/catalog/src/solid/ui/button.tsx)",
    ),
    state.lines.join("\n"),
  );
  assert.deepEqual(
    state.generators.map(([kind, , fresh]) => [kind, fresh]),
    [["catalog", false]],
  );
  assert.equal(state.builds.length, 0);

  // An input that changes during the build discards the overlay and builds again; the generators
  // run only for what changed.
  state.writes.catalog = [];
  state.buildResults = [
    { ok: true, inputsChanged: ["packages/helm/src/view.ts"], declarationsChanged: [] },
  ];
  change("packages/helm/src/panel/tool-card.tsx");
  await until(() => state.swaps.length === 1, "the rebuilt swap");
  assert.deepEqual(kinds(state), ["catalog", "ui"]);
  assert.equal(state.builds.length, 2);
  assert.ok(state.removed.includes("/overlays/1"));
  assert.ok(
    state.lines.includes("packages/helm/src/view.ts changed during the swap build; rebuilding"),
  );
  await supervisor.stop();
});

test("a change taken during a cycle reaches the generator worker before its next request", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  // `pnpm add` during the UI stylesheet generator: the lockfile changes; it restarts start, after the worker hears of it.
  state.writes.ui = [
    ["packages/helm/src/ui-style.gen.css", "css-1"],
    ["pnpm-lock.yaml", "lock-2", "once"],
  ];
  change("packages/helm/src/panel/tool-card.tsx");
  await until(
    () => state.children.length === 2 && supervisor.inputSets.known,
    "the workspace restart",
  );
  const noted = state.events.indexOf("noted pnpm-lock.yaml");
  assert.ok(noted > state.events.indexOf("run ui"), state.events.join("\n"));
  assert.ok(
    state.lines.some((line) =>
      line.startsWith(
        "KST_RESTART_STARTED restart started: pnpm-lock.yaml (workspace configuration)",
      ),
    ),
    state.lines.join("\n"),
  );
  await supervisor.stop();
});

test("a restart runs the generators in fresh processes", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  change("packages/helm/src/protocol.ts");
  change("packages/helm/src/panel/tool-card.tsx");
  await until(() => state.children.length === 2 && supervisor.inputSets.known, "the restart");
  assert.deepEqual(
    state.generators.map(([kind, , fresh]) => [kind, fresh]),
    [["ui", true]],
  );
  await supervisor.stop();
});

test("the build's input hashes predate the generators, and new or deleted outputs are own writes", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  const button = "packages/catalog/src/solid/ui/button.tsx";
  state.files.set(button, "button-1");
  state.files.set("packages/catalog/src/templates/elements/old.gen.tsx", "old");
  // While the chain runs, a peer saves button.tsx again and the watcher has not reported it yet.
  state.writes.catalog = [
    [button, "button-2", "silent"],
    ["packages/catalog/src/templates/elements/new.gen.tsx", "new"],
    ["packages/catalog/src/templates/elements/old.gen.tsx", null],
  ];
  change(button);
  await until(() => state.builds.length === 1, "the build");
  assert.equal(state.builds[0].snapshot[button], "button-1");
  await until(() => state.swaps.length === 1, "the swap");
  await settle();
  // The created and the deleted template are the chain's own: it does not run again for them.
  assert.deepEqual(kinds(state), ["catalog"]);
  // Both stay recorded while their bytes are unchanged; the template written again is a change.
  assert.equal(supervisor.ownWritesAwaited, 2);
  state.files.set("packages/catalog/src/templates/elements/old.gen.tsx", "old");
  change("packages/catalog/src/templates/elements/old.gen.tsx");
  await until(() => state.builds.length === 2, "the build for the restored template");
  await supervisor.stop();
});

test("files the child loads after it is ready join the input sets, and a refused swap rereads the units", async () => {
  const { supervisor, state, ready, change } = fakeSupervisor();
  await ready();
  state.children[0].emit("message", { type: "loaded", files: ["packages/helm/src/late.ts"] });
  assert.equal(supervisor.inputSets.loaded.has("packages/helm/src/late.ts"), true);
  const reads = state.unitReads ?? 0;
  state.swapResults = [{ outcome: "refused", diagnostics: [] }];
  change("packages/helm/src/view.ts");
  await until(() => state.lines.some((line) => line.startsWith("swap refused")), "the refusal");
  assert.equal(state.unitReads, reads + 1);
  await supervisor.stop();
});

test("the lock names a live holder only when its pid, start time and command line match", () => {
  const own = processIdentity(process.pid);
  assert.equal(lockHolder(JSON.stringify(own))?.pid, process.pid);
  // A reused pid: another start time.
  assert.equal(lockHolder(JSON.stringify({ ...own, start: "1" })), undefined);
  for (const text of ["", "not json", JSON.stringify({ pid: 1 }), JSON.stringify({ pid: 0 })]) {
    assert.equal(lockHolder(text), undefined, text);
  }
});

test("a stale lock is taken over, a live one refuses, and a release leaves another's lock", () => {
  const root = mkdtempSync(join(tmpdir(), "source-watch-lock-"));
  const path = join(root, ".karst/source-watch.lock");
  const own = processIdentity(process.pid);
  try {
    for (const stale of [
      "",
      JSON.stringify({ ...own, start: "1" }),
      JSON.stringify({ pid: 2 ** 22 + 1, start: "1", cmdline: "x" }),
    ]) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, stale);
      const release = acquireLock(path);
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), own, stale);
      assert.throws(
        () => acquireLock(path),
        new RegExp(`\\(pid ${String(process.pid)}\\).*${path.replaceAll(".", "\\.")}`),
      );
      release();
      assert.equal(existsSync(path), false);
    }
    const release = acquireLock(path);
    // Released after another process took the lock over: that lock stays.
    const other = JSON.stringify({ pid: 2 ** 22 + 2, start: "1", cmdline: "x" });
    writeFileSync(path, other);
    release();
    assert.equal(readFileSync(path, "utf8"), other);
    // No temporary file is left behind.
    assert.deepEqual(readdirSync(dirname(path)), ["source-watch.lock"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("of two processes taking the lock at once, exactly one holds it", async () => {
  const root = mkdtempSync(join(tmpdir(), "source-watch-lock-"));
  const path = join(root, ".karst/source-watch.lock");
  const supervisorUrl = new URL("../tools/source-watch/supervisor.mjs", import.meta.url).href;
  const acquirer = (at) => `
    import { acquireLock } from ${JSON.stringify(supervisorUrl)};
    while (Date.now() < ${String(at)});
    let outcome;
    try {
      acquireLock(${JSON.stringify(path)});
      outcome = "held";
    } catch (error) {
      outcome = error.message;
    }
    process.stdout.write(outcome);
    setTimeout(() => {}, 1500);
  `;
  const run = (at) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "--eval", acquirer(at)], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.on("error", reject);
      child.on("exit", () => resolve(output));
    });
  try {
    for (let round = 0; round < 3; round += 1) {
      rmSync(dirname(path), { recursive: true, force: true });
      // Each round starts over a stale lock, so both also race the takeover.
      if (round > 0) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(
          path,
          round === 1 ? "" : JSON.stringify({ pid: 2 ** 22 + 3, start: "1", cmdline: "x" }),
        );
      }
      const at = Date.now() + 700;
      const outcomes = await Promise.all([run(at), run(at)]);
      assert.equal(outcomes.filter((outcome) => outcome === "held").length, 1, outcomes.join("\n"));
      assert.match(
        outcomes.find((outcome) => outcome !== "held"),
        /another `karst-source start --watch` \(pid \d+\) watches this checkout|keeps changing/u,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("karst-source refuses start --watch on a project runtime", () => {
  const entry = join(dirname(fileURLToPath(import.meta.url)), "../tools/karst-source.mjs");
  const result = spawnSync(process.execPath, [entry, "--project-runtime", "start", "--watch"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /start --watch runs on the checkout's runtime/u);
});

/**
 * A Pi conversation handle shaped as `nodePiWorkerSpawn` returns it: `stdout` is pushed one chunk
 * per call (the Worker pushes each JSONL record with its newline), and `exit` is the handle's own.
 */
function fakePiHandle() {
  const handle = new EventEmitter();
  handle.stdout = new Readable({ read() {} });
  return handle;
}

/** Pushes `chunks` to `handle`'s stdout and waits until the session's reader saw them. */
async function emitPi(handle, read, ...chunks) {
  const before = read.length;
  for (const chunk of chunks) handle.stdout.push(Buffer.from(chunk, "utf8"));
  await until(() => read.length === before + chunks.length, "the session reading Pi's records");
}

/** Wraps `handle` as the watch's spawn does and reads its stdout as the session does. */
function watchedPiHandle() {
  const handle = fakePiHandle();
  assert.equal(watchPiTurns(handle), handle);
  const read = [];
  // Nothing reads Pi's stream until the session does.
  assert.equal(handle.stdout.readableFlowing, null);
  handle.stdout.on("data", (chunk) => read.push(chunk));
  return { handle, read };
}

test("the watch counts a Pi conversation's turns from agent_start to agent_settled", async () => {
  const { handle, read } = watchedPiHandle();
  assert.equal(runningPiTurns(), 0);
  await emitPi(handle, read, '{"type":"agent_start"}\n');
  assert.equal(runningPiTurns(), 1);
  await emitPi(handle, read, '{"type":"agent_settled","aborted":false}\n');
  assert.equal(runningPiTurns(), 0);
  // An aborted turn settles too.
  await emitPi(handle, read, '{"type":"agent_start"}\n');
  await emitPi(handle, read, '{"type":"agent_settled","aborted":true}\n');
  assert.equal(runningPiTurns(), 0);
  handle.emit("exit", 0, null);
});

test("the watch's turn count ignores other records and reads a record split across chunks", async () => {
  const { handle, read } = watchedPiHandle();
  await emitPi(handle, read, '{"type":"agent_start"}\n');
  // Longer records, one naming a turn event in its text, change nothing.
  const text = '{"type":"agent_settled"}'.replace(/"/gu, '\\"');
  await emitPi(
    handle,
    read,
    `{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"${text}"}}\n`,
    '{"type":"agent_started"}\n',
    `{"type":"tool_execution_end","result":"${"x".repeat(200)}"}\n`,
  );
  assert.equal(runningPiTurns(), 1);
  // A settle split across chunks, two records in one chunk.
  await emitPi(
    handle,
    read,
    '{"type":"agent_se',
    'ttled","aborted":false}\n{"type":"agent_start"}\n',
  );
  assert.equal(runningPiTurns(), 1);
  handle.emit("exit", 0, null);
  assert.equal(runningPiTurns(), 0);
});

test("the watch drops a Pi conversation at its exit, with a turn still running", async () => {
  const one = watchedPiHandle();
  const two = watchedPiHandle();
  await emitPi(one.handle, one.read, '{"type":"agent_start"}\n');
  await emitPi(two.handle, two.read, '{"type":"agent_start"}\n');
  assert.equal(runningPiTurns(), 2);
  one.handle.emit("exit", null, "SIGKILL");
  assert.equal(runningPiTurns(), 1);
  // A record read after the exit counts for nothing.
  await emitPi(one.handle, one.read, '{"type":"agent_start"}\n');
  assert.equal(runningPiTurns(), 1);
  two.handle.emit("exit", 0, null);
  assert.equal(runningPiTurns(), 0);
});

test("the watcher sees writes to a file an atomic save replaced, and files in a new directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "source-watch-"));
  const seen = new Set();
  mkdirSync(join(root, "packages/helm/src"), { recursive: true });
  mkdirSync(join(root, "node_modules/x"), { recursive: true });
  writeFileSync(join(root, "packages/helm/src/view.ts"), "one");
  const watcher = watchDirectories(root, (path) => seen.add(path));
  try {
    const sees = async (path, write) => {
      seen.clear();
      write();
      await until(() => seen.has(path), path);
    };
    // An editor's atomic save: a temporary file renamed over the original.
    await sees("packages/helm/src/view.ts", () => {
      writeFileSync(join(root, "packages/helm/src/.view.ts.tmp"), "two");
      renameSync(
        join(root, "packages/helm/src/.view.ts.tmp"),
        join(root, "packages/helm/src/view.ts"),
      );
    });
    await sees("packages/helm/src/view.ts", () =>
      writeFileSync(join(root, "packages/helm/src/view.ts"), "three"),
    );
    await sees("packages/helm/src/panel/tool-card.tsx", () => {
      mkdirSync(join(root, "packages/helm/src/panel"));
      writeFileSync(join(root, "packages/helm/src/panel/tool-card.tsx"), "card");
    });
    await sees("packages/helm/src/panel/tool-card.tsx", () =>
      writeFileSync(join(root, "packages/helm/src/panel/tool-card.tsx"), "card 2"),
    );
    seen.clear();
    writeFileSync(join(root, "node_modules/x/index.js"), "ignored");
    await settle();
    assert.deepEqual([...seen], []);
  } finally {
    watcher.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the watcher sees a directory deleted and created again, or replaced by a rename", async () => {
  const root = mkdtempSync(join(tmpdir(), "source-watch-"));
  const seen = new Set();
  mkdirSync(join(root, "pkg/src"), { recursive: true });
  writeFileSync(join(root, "pkg/src/a.ts"), "1");
  const watcher = watchDirectories(root, (path) => seen.add(path));
  try {
    const sees = async (path, write) => {
      seen.clear();
      write();
      await until(() => seen.has(path), path);
    };
    // Deleted and created again within one event batch.
    await sees("pkg/src/a.ts", () => {
      rmSync(join(root, "pkg/src"), { recursive: true });
      mkdirSync(join(root, "pkg/src"));
      writeFileSync(join(root, "pkg/src/a.ts"), "2");
    });
    await settle();
    await sees("pkg/src/a.ts", () => writeFileSync(join(root, "pkg/src/a.ts"), "3"));
    // Replaced by a rename: its files are reported, and later writes too.
    mkdirSync(join(root, "pkg/src.new"));
    writeFileSync(join(root, "pkg/src.new/b.ts"), "1");
    await sees("pkg/src/b.ts", () => {
      rmSync(join(root, "pkg/src"), { recursive: true });
      renameSync(join(root, "pkg/src.new"), join(root, "pkg/src"));
    });
    await settle();
    await sees("pkg/src/b.ts", () => writeFileSync(join(root, "pkg/src/b.ts"), "2"));
  } finally {
    watcher.close();
    rmSync(root, { recursive: true, force: true });
  }
});

/** A fake generator worker: `<checkout>/mode` says how each worker answers; `<checkout>/workers` counts them. */
const FAKE_WORKER = `
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const checkout = process.argv[2];
appendFileSync(join(checkout, "workers"), "w");
const number = readFileSync(join(checkout, "workers"), "utf8").length;
const mode = readFileSync(join(checkout, "mode"), "utf8").trim();
process.on("message", (message) => {
  if (message.type !== "run") return;
  const done = (reply, exit) => process.send({ type: "done", id: message.id, ...reply }, () => { if (exit) process.exit(0); });
  if (mode === "stale-first" && number === 1) return done({ code: 1, stale: true }, true);
  if (mode === "lost") return process.exit(0);
  if (mode === "retire") return done({ code: 0, retire: true }, true);
  setTimeout(() => done({ code: 7 }), 200);
});
process.on("disconnect", () => process.exit(0));
`;

async function withFakeWorker(mode, work) {
  const root = mkdtempSync(join(tmpdir(), "source-watch-worker-"));
  writeFileSync(join(root, "worker.mjs"), FAKE_WORKER);
  writeFileSync(join(root, "mode"), mode);
  writeFileSync(join(root, "workers"), "");
  const lines = [];
  const client = generatorWorker(root, (line) => lines.push(line), {
    script: join(root, "worker.mjs"),
    execArgv: [],
  });
  try {
    await work(client, {
      lines,
      workers: () => readFileSync(join(root, "workers"), "utf8").length,
    });
  } finally {
    client.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

test("the worker client settles each worker's own requests (review finding 1)", async () => {
  // The stale worker exits; its exit must not answer the request resent to the next worker.
  await withFakeWorker("stale-first", async (client, { lines, workers }) => {
    assert.deepEqual(await client.run("catalog", []), { code: 7, skipped: false });
    assert.ok(
      lines.includes(
        "the generator worker's modules changed; running the request in a fresh worker",
      ),
    );
    assert.ok(workers() >= 2);
  });
  // A worker that exits without an answer failed the request.
  await withFakeWorker("lost", async (client, { lines }) => {
    assert.deepEqual(await client.run("catalog", []), { code: 1, skipped: false });
    assert.ok(lines.includes("the generator worker exited without an answer"));
  });
  // A workspace configuration change replaces an idle worker.
  await withFakeWorker("answer", async (client, { workers }) => {
    client.start();
    await until(() => workers() === 1, "the worker");
    client.noteChanges(["packages/catalog/package.json"]);
    await until(() => workers() === 2, "the replacement worker");
    client.noteChanges(["packages/catalog/src/button.tsx"]);
    // The catalog typecheck step's build info is not workspace configuration.
    client.noteChanges([
      "packages/catalog/tsconfig.tsbuildinfo",
      "packages/catalog/tsconfig.test.tsbuildinfo",
    ]);
    assert.deepEqual(await client.run("ui", []), { code: 7, skipped: false });
    assert.equal(workers(), 2);
  });
  // A workspace change while a request runs replaces the worker once the request ends.
  await withFakeWorker("answer", async (client, { workers }) => {
    const running = client.run("ui", []);
    await until(() => workers() === 1, "the worker");
    client.noteChanges(["pnpm-lock.yaml"]);
    assert.deepEqual(await running, { code: 7, skipped: false });
    await until(() => workers() === 2, "the replacement worker");
    assert.equal(client.starts(), 2);
    assert.deepEqual(await client.run("ui", []), { code: 7, skipped: false });
    assert.equal(client.starts(), 2);
  });
  // A retiring worker's answer stands; the next request goes to a new worker.
  await withFakeWorker("retire", async (client, { workers }) => {
    assert.deepEqual(await client.run("catalog", []), { code: 0, skipped: false });
    await until(() => workers() === 2, "the replacement worker");
    assert.deepEqual(await client.run("catalog", []), { code: 0, skipped: false });
  });
});

/** Stub generators for the real worker: a program over `packages/catalog/src`, a token stylesheet. */
const WORKER_STUBS = {
  "scripts/catalog-program.mts": `
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export function warmCatalogProgram() {
  return {
    load() {
      appendFileSync(join(ROOT, "loads"), "l");
      const dir = join(ROOT, "packages/catalog/src");
      const files = readdirSync(dir).filter((name) => name.endsWith(".ts")).map((name) => ({ fileName: join(dir, name), text: readFileSync(join(dir, name), "utf8") }));
      return { loaded: { program: { getSourceFiles: () => files } }, parsedFiles: 0 };
    },
  };
}`,
  "scripts/gen-ui-style.mts": `
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_OUTPUT = join(ROOT, "packages/helm/src/ui-style.gen.css");
export function panelSources() {
  const dir = join(ROOT, "packages/helm/src/panel");
  return readdirSync(dir).sort().map((name) => ({ path: "packages/helm/src/panel/" + name, content: readFileSync(join(dir, name), "utf8") }));
}
export const classes = (content) => [...content.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(" "));
export function catalogImportNames() { return []; }
export async function buildUiStylesheet({ panel }) {
  appendFileSync(join(ROOT, "builds"), "b");
  const tokens = [...new Set(panel.flatMap((source) => classes(source.content)))].sort();
  return { css: tokens.map((token) => "." + token + " {}").join("\\n") + "\\n", sources: panel, catalogExports: [], candidates: tokens, requiredThemeNames: [] };
}`,
  "packages/style-engine/src/oxide-scanner.ts": `
import { classes } from "../../../scripts/gen-ui-style.mts";
export function discoverProjectCandidates({ sourceSet }) {
  return { tokens: [...new Set(sourceSet.documents.flatMap((document) => classes(document.content)))].sort() };
}`,
  "scripts/gen-catalog-style.mts": `
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export function readCatalogThemeCss() { return readFileSync(join(ROOT, "packages/catalog/src/theme.css"), "utf8"); }`,
  "packages/catalog/src/a.ts": "export const a = 1;\n",
  "packages/catalog/src/theme.css": ":root {}\n",
  "packages/helm/src/panel/tool-card.tsx": `export const Card = () => <p class="font-semibold">{status}</p>;\n`,
};

test("the generator worker skips an unchanged panel, reloads a changed program, and answers stale", async () => {
  const root = mkdtempSync(join(tmpdir(), "source-watch-stubs-"));
  for (const [path, text] of Object.entries(WORKER_STUBS)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const count = (name) => {
    try {
      return readFileSync(join(root, name), "utf8").length;
    } catch {
      return 0;
    }
  };
  const lines = [];
  const client = generatorWorker(root, (line) => lines.push(line), {
    execArgv: ["--import", import.meta.resolve("tsx")],
  });
  const card = "packages/helm/src/panel/tool-card.tsx";
  try {
    // No stylesheet on disk yet: the first run builds it.
    assert.deepEqual(await client.run("ui", []), { code: 0, skipped: false });
    const css = readFileSync(join(root, "packages/helm/src/ui-style.gen.css"), "utf8");
    assert.equal(css, ".font-semibold {}\n");
    // A behavior edit keeps the classes: skipped, nothing built.
    const builds = count("builds");
    writeFileSync(
      join(root, card),
      `export const Card = () => <p class="font-semibold">{status} =</p>;\n`,
    );
    assert.deepEqual(await client.run("ui", [card]), { code: 0, skipped: true });
    assert.equal(count("builds"), builds);
    // A class edit builds.
    writeFileSync(
      join(root, card),
      `export const Card = () => <p class="font-semibold tracking-wide">{status}</p>;\n`,
    );
    assert.deepEqual(await client.run("ui", [card]), { code: 0, skipped: false });
    assert.equal(
      readFileSync(join(root, "packages/helm/src/ui-style.gen.css"), "utf8"),
      ".font-semibold {}\n.tracking-wide {}\n",
    );
    // A changed program file reloads the program and builds, though the panel kept its classes.
    const loads = count("loads");
    writeFileSync(join(root, "packages/catalog/src/a.ts"), "export const a = 2;\n");
    assert.deepEqual(await client.run("ui", ["packages/catalog/src/a.ts"]), {
      code: 0,
      skipped: false,
    });
    assert.equal(count("loads"), loads + 1);
    // A changed module the worker loaded: it answers stale, and a fresh worker runs the request;
    // seeded from the stylesheet on disk, it finds the panel unchanged.
    writeFileSync(
      join(root, "scripts/gen-catalog-style.mts"),
      `${WORKER_STUBS["scripts/gen-catalog-style.mts"]}\n// edited\n`,
    );
    assert.deepEqual(await client.run("ui", []), { code: 0, skipped: true });
    assert.ok(
      lines.includes(
        "the generator worker's modules changed; running the request in a fresh worker",
      ),
      lines.join("\n"),
    );
  } finally {
    client.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the step graph starts each step after the steps it reads, side by side, and fails after started steps settle", async () => {
  const events = [];
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const fake = (name, after, { ms = 20, code = 0, inProcess = false } = {}) => ({
    name,
    after,
    inProcess,
    run: async () => {
      events.push(["start", name]);
      await sleep(ms);
      events.push(["end", name]);
      return code;
    },
  });
  const at = (phase, name) => events.findIndex(([p, n]) => p === phase && n === name);
  const graph = [
    fake("exports", []),
    fake("guidance", [], { ms: 60 }),
    fake("program", ["exports"], { inProcess: true }),
    fake("census", ["exports"], { ms: 60 }),
    fake("roster", ["program"], { inProcess: true }),
    fake("templates", ["roster"], { ms: 40 }),
    fake("classes", ["roster"], { inProcess: true }),
    fake("typecheck", ["classes", "templates"]),
  ];
  assert.deepEqual(await runSteps(graph), { code: 0 });
  for (const step of graph) {
    for (const dependency of step.after)
      assert.ok(
        at("end", dependency) < at("start", step.name),
        `${step.name} after ${dependency}: ${JSON.stringify(events)}`,
      );
  }
  // Independent steps overlap; a process ready with an in-process step starts first.
  assert.ok(at("start", "guidance") < at("end", "exports"));
  assert.ok(at("start", "census") < at("start", "program"));
  assert.ok(
    at("start", "templates") < at("end", "classes") &&
      at("start", "classes") < at("end", "templates"),
  );

  // A failing step: nothing starts after it, and the result waits for the step still running.
  events.length = 0;
  let settled = false;
  const result = runSteps([
    fake("slow", [], { ms: 120 }),
    fake("fails", [], { ms: 10, code: 3 }),
    fake("after", ["fails"]),
    fake("later", ["slow"]),
  ]).then((value) => {
    settled = true;
    return value;
  });
  await sleep(60);
  assert.equal(settled, false);
  assert.deepEqual(await result, { code: 3 });
  assert.ok(at("end", "slow") >= 0);
  assert.equal(at("start", "after"), -1);
  assert.equal(at("start", "later"), -1);
  // A thrown step fails the run; an unknown dependency is refused.
  const errors = [];
  assert.deepEqual(
    await runSteps(
      [
        {
          name: "throws",
          after: [],
          run: () => {
            throw new Error("x");
          },
        },
      ],
      { onError: (step) => errors.push(step.name) },
    ),
    { code: 1 },
  );
  assert.deepEqual(errors, ["throws"]);
  assert.throws(() => runSteps([fake("a", ["missing"])]), /unknown step missing/);
});

test("a recorded step's basis holds until an input, a listed directory or an output changes, or a new file may shadow a module", () => {
  const root = mkdtempSync(join(tmpdir(), "source-watch-record-"));
  const file = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  file("lib/helper.mjs", 'export const prefix = "// ";\n');
  file("input.txt", "one\n");
  file("dir/a.tsx", "a\n");
  file(
    "gen.mjs",
    `import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { prefix } from "./lib/helper.mjs";
const text = prefix + readFileSync("input.txt", "utf8") + readdirSync("dir").join(",") + String(existsSync("absent.txt"));
let current = null;
try { current = readFileSync("out.txt", "utf8"); } catch {}
if (current !== text) writeFileSync("out.txt", text);
if (process.argv[2] === "spawn") spawnSync(process.execPath, ["-e", "0"]);
if (process.argv[2] === "recursive") readdirSync("dir", { recursive: true });
`,
  );
  const recorder = fileURLToPath(
    new URL("../tools/source-watch/step-recorder.mjs", import.meta.url),
  );
  const record = (...args) => {
    const output = join(root, "record.json");
    rmSync(output, { force: true });
    const run = spawnSync(process.execPath, ["--import", recorder, "gen.mjs", ...args], {
      cwd: root,
      env: { ...process.env, [STEP_RECORD_ENV]: output },
    });
    assert.equal(run.status, 0, run.stderr.toString());
    return stepBasis(readStepRecord(output), [join(root, "out.txt")]);
  };
  try {
    const basis = record();
    assert.ok(basis !== undefined);
    assert.equal(basisChange(basis), undefined);
    assert.ok(
      basis.paths.has(join(root, "lib/helper.mjs")) && basis.paths.has(join(root, "absent.txt")),
    );
    // The output the run wrote is its basis, not the bytes it compared before writing.
    assert.equal(basis.paths.get(join(root, "out.txt")), probe(join(root, "out.txt")));
    // A new entry changes its directory's listing.
    const changes = [
      ["input.txt", "two\n"],
      ["lib/helper.mjs", 'export const prefix = "# ";\n'],
      ["dir/b.tsx", "b\n", "dir"],
      ["absent.txt", ""],
      ["out.txt", "edited\n"],
    ];
    for (const [path, text, changed = path] of changes) {
      const before = existsSync(join(root, path)) ? readFileSync(join(root, path)) : undefined;
      file(path, text);
      assert.equal(basisChange(basis), join(root, changed), path);
      if (before === undefined) rmSync(join(root, path));
      else writeFileSync(join(root, path), before);
      assert.equal(basisChange(basis), undefined, path);
    }
    // A new file that an import of `./lib/helper` could resolve to; other new files do not touch it.
    assert.equal(basisTouched(basis, [join(root, "lib/helper.ts")]), true);
    assert.equal(basisTouched(basis, [join(root, "lib/other.ts"), join(root, "input.txt")]), false);
    // A step that starts a process reads what the recorder cannot see: no basis.
    assert.equal(record("spawn"), undefined);
    // So does a recursive listing: the probe hashes only the listed directory's own entries.
    assert.equal(record("recursive"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Stub catalog chain steps for the real worker; each marks its start and end in `node_modules/.steps`. */
const CHAIN_STUBS = {
  // The marks live where no step's record looks: installed packages are not recorded.
  "scripts/stub-step.mjs": `
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export function stub(name, ms, work = () => 0) {
  mkdirSync(join(ROOT, "node_modules"), { recursive: true });
  appendFileSync(join(ROOT, "node_modules/.steps"), name + " start " + Date.now() + "\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const code = work();
  appendFileSync(join(ROOT, "node_modules/.steps"), name + " end " + Date.now() + "\\n");
  return code;
}
export const flag = (name) => existsSync(join(ROOT, name));`,
  "scripts/gen-catalog-exports.mts": `import { stub } from "./stub-step.mjs"; stub("exports", 150);`,
  "scripts/solid-kernel-vendor.mjs": `import { stub } from "./stub-step.mjs"; stub("vendor", 20);`,
  "scripts/gen-composite-copies.mts": `import { stub } from "./stub-step.mjs"; stub("composite copies", 20);`,
  "scripts/gen-guidance.mjs": `import { readFileSync, writeFileSync } from "node:fs";
import { flag, stub } from "./stub-step.mjs";
stub("guidance", flag("slow-guidance") ? 1500 : 300, () => { writeFileSync("packages/authoring-surface/src/guidance.gen.ts", readFileSync("packages/authoring-surface/guidance/a.md", "utf8")); return 0; });`,
  "scripts/gen-catalog-release-inputs.mjs": `import { flag, stub } from "./stub-step.mjs";
process.exitCode = stub("census", 300, () => (flag("fail-census") ? 1 : 0));`,
  "scripts/gen-template-tables.mts": `import { readFileSync, writeFileSync } from "node:fs";
import { stub } from "./stub-step.mjs";
stub("templates", 200, () => {
  const text = "// " + readFileSync("packages/catalog/src/templates/t.tsx", "utf8");
  let current = null;
  try { current = readFileSync("packages/catalog/src/templates/tables.gen.ts", "utf8"); } catch {}
  if (current !== text) writeFileSync("packages/catalog/src/templates/tables.gen.ts", text);
  return 0;
});`,
  "scripts/gen-blueprint-tables.mts": `import { readFileSync, writeFileSync } from "node:fs";
import { stub } from "./stub-step.mjs";
stub("blueprints", 100, () => { writeFileSync("packages/project-service/src/blueprints.gen.ts", readFileSync("packages/catalog/src/templates/tables.gen.ts", "utf8")); return 0; });`,
  "scripts/gen-recipe-tables.mts": `import { readFileSync, writeFileSync } from "node:fs";
import { stub } from "./stub-step.mjs";
stub("recipes", 50, () => { writeFileSync("packages/authoring-surface/src/recipes.gen.ts", readFileSync("packages/project-service/src/blueprints.gen.ts", "utf8")); return 0; });`,
  "scripts/stub-typecheck.mjs": `import { stub } from "./stub-step.mjs"; stub("typecheck", 50);`,
  "scripts/gen-solid-catalog-roster.mts": `import { stub } from "./stub-step.mjs"; export const main = () => stub("roster", 600);`,
  "scripts/gen-derived-element-templates.mts": `import { stub } from "./stub-step.mjs"; export const main = () => stub("element templates", 20);`,
  "scripts/gen-catalog-component-classes.mts": `import { stub } from "./stub-step.mjs"; export const main = () => stub("component classes", 1500);`,
  "scripts/gen-catalog-style.mts": `${WORKER_STUBS["scripts/gen-catalog-style.mts"]}
import { stub } from "./stub-step.mjs";
export const main = () => stub("catalog style", 20);`,
  "pnpm-workspace.yaml": "packages:\n  - packages/catalog\n",
  "package.json": '{ "name": "stub-root", "private": true }\n',
  "packages/catalog/package.json":
    '{ "name": "@karst/catalog", "private": true, "scripts": { "typecheck": "node ../../scripts/stub-typecheck.mjs" } }\n',
  "packages/catalog/src/templates/t.tsx": "export const T = 1;\n",
  "packages/authoring-surface/guidance/a.md": "# a\n",
  "packages/authoring-surface/src/.keep": "",
  "packages/project-service/src/.keep": "",
};

test("the worker's catalog chain overlaps independent steps, skips unchanged ones, and fails after started steps settle", async () => {
  const root = mkdtempSync(join(tmpdir(), "source-watch-chain-"));
  for (const [path, text] of Object.entries({ ...WORKER_STUBS, ...CHAIN_STUBS })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  /** Each chain run's step marks: name to { start, end }. */
  const marks = () => {
    let text = "";
    try {
      text = readFileSync(join(root, "node_modules/.steps"), "utf8");
    } catch {
      // No step marked yet.
    }
    rmSync(join(root, "node_modules/.steps"), { force: true });
    const steps = {};
    for (const line of text.split("\n").filter(Boolean)) {
      const [phase, time] = line.split(" ").slice(-2);
      const name = line.split(" ").slice(0, -2).join(" ");
      (steps[name] ??= {})[phase] = Number(time);
    }
    return steps;
  };
  const client = generatorWorker(root, () => {}, {
    execArgv: ["--import", import.meta.resolve("tsx")],
  });
  const all = [
    "exports",
    "vendor",
    "composite copies",
    "guidance",
    "census",
    "roster",
    "element templates",
    "catalog style",
    "component classes",
    "templates",
    "blueprints",
    "recipes",
    "typecheck",
  ];
  try {
    assert.deepEqual(await client.run("catalog", []), { code: 0, skipped: false });
    let steps = marks();
    assert.deepEqual(Object.keys(steps).sort(), [...all].sort());
    const after = (step, dependency) =>
      assert.ok(
        steps[step].start >= steps[dependency].end,
        `${step} after ${dependency}: ${JSON.stringify(steps)}`,
      );
    after("vendor", "exports");
    after("census", "vendor");
    after("roster", "vendor");
    after("composite copies", "vendor");
    after("roster", "composite copies");
    after("templates", "catalog style");
    after("blueprints", "templates");
    after("recipes", "blueprints");
    after("typecheck", "component classes");
    after("typecheck", "templates");
    // Guidance beside the exports; census beside the roster; templates beside component classes.
    assert.ok(steps.guidance.start < steps.exports.end);
    assert.ok(steps.census.start < steps.roster.end);
    assert.ok(steps.templates.start < steps["component classes"].end);
    assert.equal(
      readFileSync(join(root, "packages/project-service/src/blueprints.gen.ts"), "utf8"),
      "// export const T = 1;\n",
    );

    // Nothing changed: the recorded steps skip, the others run. A first run that transforms the
    // stubs with tsx's esbuild worker, a thread the recorder cannot see into, is no basis: then the
    // second run records again.
    const second = await client.run("catalog", []);
    assert.equal(second.code, 0);
    assert.ok(second.unchanged.includes("guidance"));
    assert.equal(marks().guidance, undefined);
    assert.deepEqual(await client.run("catalog", []), {
      code: 0,
      skipped: false,
      unchanged: ["guidance", "templates", "blueprints", "recipes"],
    });
    steps = marks();
    assert.deepEqual(
      Object.keys(steps).sort(),
      all
        .filter((name) => !["guidance", "templates", "blueprints", "recipes"].includes(name))
        .sort(),
    );

    // A template edit runs templates, whose changed table runs blueprints; guidance still skips.
    writeFileSync(join(root, "packages/catalog/src/templates/t.tsx"), "export const T = 2;\n");
    assert.deepEqual(await client.run("catalog", ["packages/catalog/src/templates/t.tsx"]), {
      code: 0,
      skipped: false,
      unchanged: ["guidance"],
    });
    steps = marks();
    assert.ok(
      steps.templates !== undefined &&
        steps.blueprints !== undefined &&
        steps.recipes !== undefined &&
        steps.guidance === undefined,
      JSON.stringify(steps),
    );
    assert.equal(
      readFileSync(join(root, "packages/project-service/src/blueprints.gen.ts"), "utf8"),
      "// export const T = 2;\n",
    );

    // An output edited on disk runs its step again, though no input changed.
    writeFileSync(join(root, "packages/authoring-surface/src/guidance.gen.ts"), "edited\n");
    assert.deepEqual(
      await client.run("catalog", ["packages/authoring-surface/src/guidance.gen.ts"]),
      {
        code: 0,
        skipped: false,
        unchanged: ["templates", "blueprints", "recipes"],
      },
    );
    steps = marks();
    assert.ok(steps.guidance !== undefined && steps.templates === undefined, JSON.stringify(steps));
    assert.equal(
      readFileSync(join(root, "packages/authoring-surface/src/guidance.gen.ts"), "utf8"),
      "# a\n",
    );

    // A failing step fails the chain; the slow guidance it overlapped finishes first, and the steps
    // after the failure do not start. (The stub reads both flags, so creating them reruns it.)
    writeFileSync(join(root, "slow-guidance"), "");
    writeFileSync(join(root, "fail-census"), "");
    const result = await client.run("catalog", ["slow-guidance", "fail-census"]);
    steps = marks();
    assert.notEqual(result.code, 0);
    assert.ok(steps.guidance?.end !== undefined, JSON.stringify(steps));
    assert.ok(
      steps.census?.end !== undefined &&
        steps.typecheck === undefined &&
        steps.blueprints === undefined &&
        steps.recipes === undefined,
      JSON.stringify(steps),
    );
  } finally {
    client.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

/** The real warm catalog program over a small catalog; each load appends its counts to `node_modules/.loads`. */
const WARM_PROGRAM_STUBS = {
  "scripts/catalog-program.mts": `
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { warmCatalogProgram as warm } from ${JSON.stringify(new URL("./catalog-program.mts", import.meta.url).href)};
export function warmCatalogProgram(root) {
  const program = warm(root);
  return {
    load() {
      let row;
      try {
        const loaded = program.load();
        row = { parsedFiles: loaded.parsedFiles, files: loaded.loaded.program.getRootFileNames().length };
        return loaded;
      } catch (error) {
        row = { error: error.message };
        throw error;
      } finally {
        mkdirSync(join(root, "../../node_modules"), { recursive: true });
        appendFileSync(join(root, "../../node_modules/.loads"), JSON.stringify(row) + "\\n");
      }
    },
  };
}`,
  "packages/catalog/tsconfig.json": JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, types: [] },
    include: ["src/*.ts", "src/solid/**/*.ts"],
  }),
  "packages/catalog/src/index.ts": 'export { value } from "./solid/index";\n',
  "packages/catalog/src/solid/index.ts": 'export const value: string = "first";\n',
};

test("the worker keeps its catalog program's syntax trees across runs, parses only what changed, and refuses an invalid program before the generators", async () => {
  const root = mkdtempSync(join(tmpdir(), "source-watch-warm-"));
  for (const [path, text] of Object.entries({
    ...WORKER_STUBS,
    ...CHAIN_STUBS,
    ...WARM_PROGRAM_STUBS,
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const take = (name) => {
    let text = "";
    try {
      text = readFileSync(join(root, "node_modules", name), "utf8");
    } catch {
      // Nothing written yet.
    }
    rmSync(join(root, "node_modules", name), { force: true });
    return text.split("\n").filter(Boolean);
  };
  const loads = () => take(".loads").map((line) => JSON.parse(line));
  const started = () =>
    take(".steps")
      .filter((line) => line.split(" ").at(-2) === "start")
      .map((line) => line.split(" ").slice(0, -2).join(" "));
  const client = generatorWorker(root, () => {}, {
    execArgv: ["--import", import.meta.resolve("tsx")],
  });
  const solid = "packages/catalog/src/solid/index.ts";
  const added = "packages/catalog/src/added.ts";
  try {
    assert.equal((await client.run("catalog", [])).code, 0);
    // The seed's load parsed every file; the chain's found nothing changed.
    const [seed, first] = loads();
    assert.ok(seed.parsedFiles >= 3, JSON.stringify(seed));
    assert.equal(first.parsedFiles, 0, JSON.stringify(first));
    take(".steps");

    // A body edit: the edited file alone is parsed again.
    writeFileSync(join(root, solid), 'export const value: string = "second";\n');
    assert.equal((await client.run("catalog", [solid])).code, 0);
    const [edit] = loads();
    assert.equal(edit.parsedFiles, 1, JSON.stringify(edit));
    assert.ok(started().includes("roster"));

    // A new file no file imports joins the program; its type error refuses the program before
    // any in-process step starts.
    writeFileSync(join(root, added), "export const added: string = 1;\n");
    const refused = await client.run("catalog", [added]);
    assert.notEqual(refused.code, 0);
    const [refusal] = loads();
    assert.match(
      refusal.error,
      /^catalog TypeScript Program is invalid: src\/added\.ts\(1,14\): error TS2322: Type 'number' is not assignable to type 'string'/u,
    );
    const steps = started();
    assert.ok(
      steps.includes("exports") &&
        !steps.some((name) =>
          ["roster", "element templates", "catalog style", "component classes"].includes(name),
        ),
      steps.join(","),
    );

    // Its fix: the new file alone is parsed; the program holds it.
    writeFileSync(join(root, added), 'export const added: string = "added";\n');
    assert.equal((await client.run("catalog", [added])).code, 0);
    const [fixed] = loads();
    assert.deepEqual(fixed, { parsedFiles: 1, files: first.files + 1 });
    assert.ok(started().includes("component classes"));
  } finally {
    client.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
