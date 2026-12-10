/**
 * The generator worker of `karst-source start --watch`:
 * one long-lived process, forked by the supervisor with tsx, that runs the UI stylesheet
 * generator and the catalog chain on request. Its output is the generators' own: the in-process
 * steps call the same `main` functions as `scripts/catalog-generators.mts`, and the other steps run
 * the scripts `scripts/catalog.mjs` runs, as processes. Unlike `scripts/catalog.mjs`, it runs the
 * chain's steps side by side where their data allow (`catalogSteps`), and skips a recorded step
 * (guidance, templates, blueprints, recipes) whose recorded inputs and outputs are unchanged since its last
 * run here (`step-inputs.mjs`).
 *
 * What it keeps between requests:
 * - the basis of the guidance, templates, blueprints and recipes steps' last passing runs (`bases`).
 * - the catalog program's syntax trees (`warmCatalogProgram`). Each load checks the catalog with a
 *   cold tsrs run, as regeneration does, then builds a new unchecked program for the in-process
 *   steps over the trees of the files whose text is unchanged. A catalog run loads it; a UI
 *   stylesheet run reloads it only when a file it holds changed.
 * - each panel file's Oxide tokens and `@karst/catalog` imports at the last UI stylesheet build
 *   whose stylesheet is on disk. The stylesheet is a function of the union of those tokens, the
 *   catalog components the imports name (from the program), the catalog theme and the Tailwind pin;
 *   a UI stylesheet request whose files keep their tokens and imports, with the rest unchanged,
 *   skips the build.
 *
 * It runs checkout modules, so a request first checks that none of the modules it loaded changed
 * since it loaded them, and again once its steps are done; if one did, it answers `stale` and exits,
 * and the supervisor resends the request to a fresh worker. When every module that changed during
 * the steps is a generator output (the catalog chain rewrites `knowledge.gen.ts`, which the UI
 * stylesheet code imports), the steps read them before they changed, as a fresh process would: the
 * worker answers the result with `retire` and exits, and the next request goes to a fresh worker.
 *
 * Usage: `node --import tsx generator-worker.mjs <checkout>`. IPC, supervisor to worker:
 * `{ type: "run", id, kind: "ui" | "catalog", dirty }`, where `dirty` lists the checkout paths
 * changed since the previous request. Worker to supervisor: `{ type: "loaded", files }`,
 * `{ type: "ready" }` once seeded, and `{ type: "done", id, code, skipped?, unchanged?, stale?, retire? }`,
 * where `unchanged` names the catalog steps a run skipped as unchanged.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

import { generatedOutput } from "./classify.mjs";
import { runSteps } from "./schedule.mjs";
import {
  STEP_RECORD_ENV,
  basisChange,
  basisTouched,
  readStepRecord,
  stepBasis,
} from "./step-inputs.mjs";

const CHECKOUT = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "../..");
const slash = (path) => path.split(sep).join("/");
const hashText = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fileHash(path) {
  try {
    return hashText(readFileSync(join(CHECKOUT, path)));
  } catch {
    return null;
  }
}

/** Checkout modules this process loaded, with their bytes' hash when loaded. */
const loaded = new Map();
let reported = [];
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) {
      const path = slash(relative(CHECKOUT, fileURLToPath(url.replace(/\?.*$/u, ""))));
      if (
        !path.startsWith("../") &&
        !path.split("/").includes("node_modules") &&
        !loaded.has(path)
      ) {
        loaded.set(path, fileHash(path));
        reported.push(path);
      }
    }
    return nextLoad(url, context);
  },
});

function send(message) {
  if (process.connected) process.send(message);
}

function reportLoaded() {
  if (reported.length === 0) return;
  send({ type: "loaded", files: reported });
  reported = [];
}

/** The loaded modules whose bytes changed since they were loaded. */
function staleModules() {
  return [...loaded].filter(([path, hash]) => fileHash(path) !== hash).map(([path]) => path);
}

const NODE = process.execPath;
/** The tsx loader beside this module: the checkout's. */
const TSX = ["--import", import.meta.resolve("tsx")];
const RECORDER = fileURLToPath(new URL("./step-recorder.mjs", import.meta.url));
let recordCount = 0;

const TIMER = fileURLToPath(new URL("./step-timer.mjs", import.meta.url));

/** Run one step as a process (`step-timer.mjs` reports it); resolves with its exit status once it closed. */
function step(name, command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [TIMER, name, command, ...args], {
      cwd: CHECKOUT,
      stdio: ["ignore", "inherit", "inherit"],
      ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    });
    child.once("error", (error) => {
      console.error(error.message);
      console.log(`catalog: FAIL ${name}`);
      resolve(1);
    });
    child.once("close", (code) => resolve(code ?? 1));
  });
}

/**
 * The basis of each recorded step's last passing run in this worker (`step-inputs.mjs`): the
 * paths it read, probed or wrote, with their state then, and its outputs. A step whose basis
 * still holds is skipped: its inputs are the same, so its outputs are what it would write, and
 * they are on disk. A fresh worker has none, so its first chain runs every step.
 */
const bases = new Map();

/**
 * A recorded step (guidance, templates, blueprints, recipes): skipped while its basis holds, else run with
 * the recorder preloaded. `outputs` are checkout paths it writes.
 */
async function recordedStep(name, args, outputs, unchanged) {
  const basis = bases.get(name);
  bases.delete(name);
  if (basis !== undefined) {
    const started = performance.now();
    const changed = basisChange(basis);
    if (changed === undefined) {
      bases.set(name, basis);
      unchanged.push(name);
      console.log(
        `catalog: SKIP ${name}: its inputs and outputs are unchanged since its last run (checked in ${(performance.now() - started).toFixed(0)}ms)`,
      );
      return 0;
    }
    console.log(
      `catalog: ${name} runs: ${slash(relative(CHECKOUT, changed))} changed since its last run`,
    );
  }
  const file = join(
    tmpdir(),
    `karst-step-record-${String(process.pid)}-${String(++recordCount)}.json`,
  );
  const code = await step(name, NODE, [...args.slice(0, -1), "--import", RECORDER, args.at(-1)], {
    [STEP_RECORD_ENV]: file,
  });
  if (code === 0) {
    const next = stepBasis(
      readStepRecord(file),
      outputs.map((path) => resolve(CHECKOUT, path)),
    );
    if (next !== undefined) bases.set(name, next);
  }
  rmSync(file, { force: true });
  return code;
}

const script = (name) => import(pathToFileURL(join(CHECKOUT, "scripts", name)).href);
const [{ warmCatalogProgram }, uiStyle, { discoverProjectCandidates }, catalogStyle] =
  await Promise.all([
    script("catalog-program.mts"),
    script("gen-ui-style.mts"),
    import(pathToFileURL(join(CHECKOUT, "packages/style-engine/src/oxide-scanner.ts")).href),
    script("gen-catalog-style.mts"),
  ]);
const UI_OUTPUT = uiStyle.DEFAULT_OUTPUT;
const CATALOG_TREE = "packages/catalog/";

const warm = warmCatalogProgram(join(CHECKOUT, "packages/catalog"));
/** The loaded catalog program, the text of each file it holds, and how many loads it follows. */
let program;
let programTexts;
let programDirty = true;
let programLoads = 0;

/** Load the program (`warm`); throws when it is invalid, before any step reads it. */
function loadProgram() {
  program = undefined;
  programDirty = true;
  programLoads += 1;
  const started = performance.now();
  const { loaded, parsedFiles } = warm.load();
  program = loaded;
  programTexts = new Map(
    program.program
      .getSourceFiles()
      .map((file) => [slash(relative(CHECKOUT, file.fileName)), file.text]),
  );
  programDirty = false;
  console.log(
    `catalog: shared TypeScript program ${(performance.now() - started).toFixed(0)}ms ` +
      `(${String(parsedFiles)} of ${String(programTexts.size)} files parsed)`,
  );
  return program;
}

/**
 * Whether `dirty` changed a file the program holds, or may add one to it; and drop the basis of a
 * recorded step that a new file may change (a module's resolution, `basisTouched`).
 */
function noteDirty(dirty) {
  const changed = dirty.map((path) => resolve(CHECKOUT, path));
  for (const [name, basis] of bases) if (basisTouched(basis, changed)) bases.delete(name);
  if (program === undefined) return;
  for (const path of dirty) {
    const text = programTexts.get(path);
    if (text !== undefined) {
      let current;
      try {
        current = readFileSync(join(CHECKOUT, path), "utf8");
      } catch {
        current = undefined;
      }
      if (current !== text) programDirty = true;
    } else if (path.startsWith(CATALOG_TREE) && /\.tsx?$/u.test(path) && !path.endsWith(".d.ts"))
      programDirty = true;
  }
}

/** One panel file's stylesheet inputs: its Oxide tokens and the catalog exports it imports. */
function fingerprint(source) {
  const tokens = discoverProjectCandidates({
    sourceSet: {
      documents: [
        {
          logicalPath: `src/${source.path}`,
          kind: "scanner-document",
          extension: extname(source.path).slice(1),
          content: source.content,
        },
      ],
      sourceNone: false,
      includeGlobs: [`src/**/*${extname(source.path)}`],
      excludeGlobs: [],
      inlineSafelist: [],
    },
  }).tokens;
  return JSON.stringify([tokens, uiStyle.catalogImportNames([source])]);
}

/**
 * The inputs of the UI stylesheet on disk: each panel file's content and fingerprint, the
 * program load it compiled against, the theme's hash and the stylesheet. Undefined when unknown.
 */
let uiBasis;

function themeHash() {
  return hashText(catalogStyle.readCatalogThemeCss());
}

/** The current panel files match the basis's tokens and imports, so the stylesheet is the same. */
function uiUnchanged() {
  if (uiBasis === undefined || programDirty || uiBasis.load !== programLoads) return false;
  if (themeHash() !== uiBasis.theme) return false;
  if (!existsSync(UI_OUTPUT) || readFileSync(UI_OUTPUT, "utf8") !== uiBasis.css) return false;
  const sources = uiStyle.panelSources();
  if (sources.length !== uiBasis.files.size) return false;
  for (const source of sources) {
    const known = uiBasis.files.get(source.path);
    if (known === undefined) return false;
    if (known.content === source.content) continue;
    try {
      if (fingerprint(source) !== known.fingerprint) return false;
    } catch {
      // A file the scan or the import check refuses: the generator reports it.
      return false;
    }
  }
  return true;
}

function writeStylesheet(css) {
  const temp = join(dirname(UI_OUTPUT), `.${basename(UI_OUTPUT)}.tmp-${process.pid}`);
  try {
    writeFileSync(temp, css, { flag: "wx" });
    renameSync(temp, UI_OUTPUT);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temporary file was never created or was already renamed.
    }
    throw error;
  }
}

/**
 * Build the UI stylesheet against the loaded program, as `gen-ui-style.mts`'s `main`
 * does, from panel files read once; write it (unless `check`), and record its basis when the
 * stylesheet on disk is the one built. Returns the exit status.
 */
async function uiStep(check) {
  const started = performance.now();
  try {
    const theme = themeHash();
    const panel = uiStyle.panelSources();
    const built = await uiStyle.buildUiStylesheet({ panel, catalogProgram: program });
    const current = existsSync(UI_OUTPUT) ? readFileSync(UI_OUTPUT, "utf8") : null;
    if (!check && current !== built.css) {
      writeStylesheet(built.css);
      console.log(
        `wrote ${slash(relative(CHECKOUT, UI_OUTPUT))} (${built.sources.length} sources, ` +
          `${built.catalogExports.length} catalog exports, ${built.candidates.length} candidates, ${built.requiredThemeNames.length} theme names)`,
      );
    }
    uiBasis = undefined;
    if ((check ? current === built.css : true) && themeHash() === theme) {
      // The load's number, not the program: the basis must not keep a replaced program alive.
      uiBasis = {
        load: programLoads,
        theme,
        css: built.css,
        files: new Map(
          panel.map((source) => [
            source.path,
            { content: source.content, fingerprint: fingerprint(source) },
          ]),
        ),
      };
    }
    if (!check) console.log(`catalog: PASS UI style ${(performance.now() - started).toFixed(0)}ms`);
    return 0;
  } catch (error) {
    uiBasis = undefined;
    console.error(
      `gen-ui-style: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`,
    );
    return 1;
  }
}

/** An exit status: the steps that ran before the program rewrote a module this process loaded. */
const STALE = "stale";

/**
 * The catalog chain as a step graph (`schedule.mjs`). `scripts/catalog.mjs` runs the same steps in
 * series in fresh processes; here a step starts once the steps whose outputs it reads are
 * done:
 * - guidance reads no catalog chain output, so it starts at once;
 * - composite copies type-checks against the exports' barrel and the vendored kernel, and the
 *   roster's knowledge serves its output, so it runs after them and before the program;
 * - census reads the exports' barrels and the vendored kernel (the catalog export's declaration
 *   program and every project export's build), so it starts after them, beside the program;
 * - the program step refuses an invalid program before any in-process step reads or writes;
 * - the in-process steps share the program's type checker, so they run in
 *   `scripts/catalog-generators.mts`'s order, one at a time;
 * - templates loads the roster, the exports' entries and the catalog style contract and reads the
 *   element templates, so it starts after catalog style, beside UI style and component classes;
 *   blueprints loads the template tables, and recipes the template tables and blueprint records;
 * - the catalog typecheck's programs include the outputs of exports, roster, element templates,
 *   catalog style, component classes and templates.
 * Every step still runs or is proven unchanged before the chain answers, so the supervisor knows
 * every changed output before it adopts.
 */
function catalogSteps(unchanged) {
  let generators;
  const inProcess = (name, after, run) => ({
    name,
    after,
    inProcess: true,
    run: async () => {
      const started = performance.now();
      const status = await run();
      if (name !== "UI style")
        console.log(
          `catalog: ${status === 0 ? "PASS" : "FAIL"} ${name} ${(performance.now() - started).toFixed(0)}ms`,
        );
      return status;
    },
  });
  return [
    {
      name: "exports",
      after: [],
      run: () => step("exports", NODE, [...TSX, "scripts/gen-catalog-exports.mts"]),
    },
    {
      name: "vendor",
      after: ["exports"],
      run: () => step("vendor", NODE, ["scripts/solid-kernel-vendor.mjs", "sync"]),
    },
    {
      name: "composite copies",
      after: ["exports", "vendor"],
      run: () => step("composite copies", NODE, [...TSX, "scripts/gen-composite-copies.mts"]),
    },
    {
      name: "guidance",
      after: [],
      run: () =>
        recordedStep(
          "guidance",
          ["scripts/gen-guidance.mjs"],
          ["packages/authoring-surface/src/guidance.gen.ts"],
          unchanged,
        ),
    },
    // The steps above rewrite generated modules this process may have loaded.
    {
      name: "loaded modules",
      after: ["exports", "vendor", "composite copies"],
      run: () => (staleModules().length > 0 ? STALE : 0),
    },
    {
      name: "census",
      after: ["loaded modules"],
      run: () => step("census", NODE, ["scripts/gen-catalog-release-inputs.mjs"]),
    },
    {
      name: "program",
      after: ["loaded modules"],
      inProcess: true,
      run: async () => {
        try {
          loadProgram();
        } catch (error) {
          console.error(
            `catalog generators: ${error instanceof Error ? error.message : String(error)}`,
          );
          return 1;
        }
        const [{ main: roster }, { main: elements }, { main: style }, { main: classes }] =
          await Promise.all([
            script("gen-solid-catalog-roster.mts"),
            script("gen-derived-element-templates.mts"),
            script("gen-catalog-style.mts"),
            script("gen-catalog-component-classes.mts"),
          ]);
        generators = { roster, elements, style, classes };
        return 0;
      },
    },
    inProcess("roster", ["program"], () => generators.roster([], program)),
    // Element templates are catalog style inputs, so they are written before the style contract.
    inProcess("element templates", ["roster"], () => generators.elements([], program)),
    inProcess("catalog style", ["element templates"], () => generators.style([], program)),
    inProcess("UI style", ["catalog style"], () => uiStep(false)),
    inProcess("component classes", ["UI style"], () => generators.classes([], program)),
    {
      name: "templates",
      after: ["catalog style"],
      run: () =>
        recordedStep(
          "templates",
          [...TSX, "scripts/gen-template-tables.mts"],
          [
            "packages/catalog/src/templates/tables.gen.ts",
            "packages/catalog/src/blueprints/template-slots.gen.ts",
          ],
          unchanged,
        ),
    },
    {
      name: "blueprints",
      after: ["templates"],
      run: () =>
        recordedStep(
          "blueprints",
          [...TSX, "scripts/gen-blueprint-tables.mts"],
          ["packages/project-service/src/blueprints.gen.ts"],
          unchanged,
        ),
    },
    {
      name: "recipes",
      after: ["blueprints"],
      run: () =>
        recordedStep(
          "recipes",
          [...TSX, "scripts/gen-recipe-tables.mts"],
          ["packages/authoring-surface/src/recipes.gen.ts"],
          unchanged,
        ),
    },
    {
      name: "catalog typecheck",
      after: ["component classes", "templates"],
      run: () => step("catalog typecheck", "pnpm", ["--filter", "@karst/catalog", "typecheck"]),
    },
  ];
}

async function catalogChain() {
  const unchanged = [];
  const { code } = await runSteps(catalogSteps(unchanged), {
    onError: (failed, error) =>
      console.error(
        `catalog: ${failed.name}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      ),
  });
  return code === STALE ? { stale: true } : { code, unchanged };
}

async function uiRun() {
  if (uiUnchanged()) return { code: 0, skipped: true };
  if (program === undefined || programDirty) {
    try {
      loadProgram();
    } catch (error) {
      console.error(
        `gen-ui-style: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`,
      );
      return { code: 1 };
    }
  }
  return { code: await uiStep(false) };
}

async function handle({ id, kind, dirty }) {
  noteDirty(dirty);
  let result = staleModules().length === 0 ? undefined : { stale: true };
  if (result === undefined) {
    try {
      result = kind === "catalog" ? await catalogChain() : await uiRun();
    } catch (error) {
      console.error(
        `generator worker: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
      result = { code: 1 };
    }
    // A module changed while the steps ran: their output may come from the old one, unless only
    // generator outputs changed, which the steps read before writing them.
    const changed = staleModules();
    if (changed.length > 0 && !result.stale)
      result = changed.every(generatedOutput) ? { ...result, retire: true } : { stale: true };
  }
  reportLoaded();
  const done = {
    type: "done",
    id,
    code: result.code ?? 1,
    ...(result.skipped ? { skipped: true } : {}),
    ...(result.unchanged?.length > 0 ? { unchanged: result.unchanged } : {}),
    ...(result.stale ? { stale: true } : {}),
    ...(result.retire ? { retire: true } : {}),
  };
  // Exit once the answer is written: an exit before the channel flushes would lose it.
  if (result.stale || result.retire) {
    if (process.connected) process.send(done, () => process.exit(0));
    else process.exit(0);
  } else send(done);
}

/** Seed: load the program and record the basis of the UI stylesheet on disk. */
async function seed() {
  try {
    loadProgram();
    await uiStep(true);
  } catch (error) {
    console.error(
      `generator worker: the catalog program does not load (${(error instanceof Error ? error.message : String(error)).split("\n")[0]}); the next request loads it`,
    );
  }
  reportLoaded();
  send({ type: "ready" });
}

// Requests run one at a time, after the seed.
let queue = seed();
process.on("message", (message) => {
  if (message?.type === "run") queue = queue.then(() => handle(message));
});
process.on("disconnect", () => process.exit(0));
