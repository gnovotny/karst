import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "@typescript/typescript6";

const CATALOG_ROOT = fileURLToPath(new URL("../packages/catalog/", import.meta.url));
const TSRS = fileURLToPath(new URL("../node_modules/.bin/tsrs", import.meta.url));

export interface LoadedCatalogProgram {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly parsed: ts.ParsedCommandLine;
  readonly entry: ts.SourceFile;
  readonly publicEntry: ts.SourceFile;
  readonly publicRoot: ts.SourceFile;
}

/**
 * The checker asks its program for a file's default module resolution mode once per import it tries
 * while naming a symbol (`getAlternativeContainingModules` walks every import of the enclosing
 * file, and caches only a non-empty answer). Rendering the roster's types from the catalog barrel
 * asks about a million times. The answer is fixed for a program, so a per-file table returns the
 * same answers without recomputing them.
 */
/** TypeScript 6 members this file uses that its public declarations omit (`@internal`). */
interface InternalProgram extends ts.Program {
  getDefaultResolutionModeForFile(file: ts.SourceFile): ts.ResolutionMode;
}

function memoizeResolutionModes(publicProgram: ts.Program): void {
  const program = publicProgram as InternalProgram;
  const compute = program.getDefaultResolutionModeForFile.bind(program);
  const modes = new Map<ts.SourceFile, ts.ResolutionMode>();
  program.getDefaultResolutionModeForFile = (file) => {
    if (!modes.has(file)) modes.set(file, compute(file));
    return modes.get(file);
  };
}

/** The catalog tsconfig and the program's root files, read now. */
function catalogConfig(catalogRoot: string): {
  readonly root: string;
  readonly configPath: string;
  readonly parsed: ts.ParsedCommandLine;
  readonly rootNames: readonly string[];
} {
  const root = resolve(catalogRoot);
  const configPath = ts.findConfigFile(root, ts.sys.fileExists.bind(ts.sys), "tsconfig.json");
  if (configPath === undefined) throw new Error(`catalog tsconfig.json not found under ${root}`);
  const config = ts.readConfigFile(configPath, ts.sys.readFile.bind(ts.sys));
  if (config.error !== undefined) {
    throw new Error(
      `catalog tsconfig is invalid: ${ts.flattenDiagnosticMessageText(config.error.messageText, "\n")}`,
    );
  }
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, undefined, configPath);
  if (parsed.errors.length !== 0) {
    throw new Error(
      `catalog tsconfig is invalid: ${ts.flattenDiagnosticMessageText(parsed.errors[0]!.messageText, "\n")}`,
    );
  }
  // Derived element modules are outputs, not source inputs. Their stale prop types must not
  // prevent regeneration; the catalog package typecheck verifies the regenerated modules.
  const elements = join(root, "src/templates/elements").replaceAll("\\", "/") + "/";
  // The component class table is an output too, read by no catalog source. Kept out, the class
  // table step rewriting it changes no program file.
  const classes = join(root, "src/component-classes.gen.ts").replaceAll("\\", "/");
  const rootNames = parsed.fileNames.filter((path) => {
    const posix = path.replaceAll("\\", "/");
    return !posix.startsWith(elements) && posix !== classes;
  });
  return { root, configPath, parsed, rootNames };
}

/**
 * The diagnostics of a cold tsrs check (`--incremental false`) of `config`, a tsconfig that extends
 * `extendsPath`, as tsc prints them without `--pretty`: `path(line,col): error TS<code>: text`,
 * paths relative to `root`, sorted (tsc reports semantic diagnostics only when there are no
 * syntactic ones). The config and `files` are written to a temporary directory under
 * `<root>/.karst/`, which git and the source watcher ignore; the extended config's `types`
 * resolve from there as they do from `root`.
 */
export function tsrsDiagnostics(
  root: string,
  extendsPath: string,
  config: Readonly<Record<string, unknown>>,
  files: ReadonlyMap<string, string> = new Map(),
): { readonly directory: string; readonly diagnostics: readonly string[] } {
  mkdirSync(join(root, ".karst"), { recursive: true });
  const absolute = mkdtempSync(join(root, ".karst", "tsrs-"));
  /** The directory as the diagnostics' paths spell it. */
  const directory = relative(root, absolute).replaceAll("\\", "/");
  try {
    for (const [name, text] of files) writeFileSync(join(absolute, name), text);
    const configPath = join(absolute, "tsconfig.json");
    writeFileSync(configPath, JSON.stringify({ extends: extendsPath, ...config }));
    const result = spawnSync(
      TSRS,
      ["-p", configPath, "--incremental", "false", "--pretty", "false"],
      { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status === 0) return { directory, diagnostics: [] };
    // A diagnostic's message chain continues on indented lines.
    const diagnostics = result.stdout
      .split(/\n(?=\S)/u)
      .map((text) => text.trimEnd())
      .filter((text) => text !== "");
    if ((result.status !== 1 && result.status !== 2) || diagnostics.length === 0) {
      throw new Error(
        `tsrs exited ${String(result.status ?? result.signal)}: ${(result.stderr || result.stdout).trim()}`,
      );
    }
    return { directory, diagnostics };
  } finally {
    rmSync(absolute, { recursive: true, force: true });
  }
}

/**
 * The catalog config (`catalogConfig`), once a cold tsrs check of its root files under it finds no
 * diagnostic. Refuses an invalid program with the first diagnostic, in tsc's order.
 */
function checkedCatalogConfig(catalogRoot: string): ReturnType<typeof catalogConfig> {
  const config = catalogConfig(catalogRoot);
  const { diagnostics } = tsrsDiagnostics(config.root, config.configPath, {
    include: [],
    files: config.rootNames,
  });
  if (diagnostics.length !== 0) {
    throw new Error(`catalog TypeScript Program is invalid: ${diagnostics[0]}`);
  }
  return config;
}

function loadedProgram(
  program: ts.Program,
  root: string,
  parsed: ts.ParsedCommandLine,
): LoadedCatalogProgram {
  const source = (path: string): ts.SourceFile => {
    const file = program.getSourceFile(path) ?? program.getSourceFile(path.replaceAll("\\", "/"));
    if (file === undefined)
      throw new Error(`catalog barrel is absent from its TypeScript Program: ${path}`);
    return file;
  };
  const entry = source(join(root, "src/solid/index.ts"));
  const publicEntry = source(join(root, "src/index.ts"));
  return {
    program,
    checker: program.getTypeChecker(),
    parsed,
    entry,
    publicEntry,
    publicRoot: publicEntry,
  };
}

/**
 * Fresh checked source snapshot, owned by one generator invocation. tsrs checks the program's root
 * files under the catalog config; the generators' TypeScript 6 checker checks nothing up front.
 */
export function loadCatalogProgram(catalogRoot = CATALOG_ROOT): LoadedCatalogProgram {
  const { root, parsed, rootNames } = checkedCatalogConfig(catalogRoot);
  const program = ts.createProgram({ rootNames: [...rootNames], options: parsed.options });
  memoizeResolutionModes(program);
  return loadedProgram(program, root, parsed);
}

export interface WarmCatalogLoad {
  readonly loaded: LoadedCatalogProgram;
  /** Files of the program parsed this load; the others kept their syntax tree. */
  readonly parsedFiles: number;
}

/**
 * The catalog program kept across loads in one process (the `dev --watch` generator worker). Each
 * load checks the catalog as `loadCatalogProgram` does (`checkedCatalogConfig`, a cold tsrs run),
 * so both refuse an invalid program with the same text, before anything uses it. It then
 * builds a new TypeScript 6 program and type checker, with nothing checked, over the syntax trees it
 * keeps: a file whose text is unchanged since the last load keeps its tree, and only the others are
 * parsed. Module resolution runs afresh each load, so a new file that an unchanged import now
 * resolves to (`a.ts` beside `a/index.ts`) is seen.
 */
export function warmCatalogProgram(catalogRoot = CATALOG_ROOT): { load(): WarmCatalogLoad } {
  let optionsKey: string | undefined;
  /** Syntax trees by file name, kind and text; a tree serves every program with these options. */
  let trees = new Map<string, { readonly text: string; readonly file: ts.SourceFile }>();
  let parsedCount = 0;
  const host = (options: ts.CompilerOptions): ts.CompilerHost => {
    const base = ts.createCompilerHost(options, true);
    return Object.assign(base, {
      getSourceFile(
        fileName: string,
        languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions,
        onError?: (message: string) => void,
      ) {
        const text = base.readFile(fileName);
        if (text === undefined) {
          onError?.(`file not found: ${fileName}`);
          return undefined;
        }
        const format =
          typeof languageVersionOrOptions === "object"
            ? String(languageVersionOrOptions.impliedNodeFormat)
            : "";
        const key = `${format}\0${fileName}`;
        const known = trees.get(key);
        if (known !== undefined && known.text === text) return known.file;
        const file = ts.createSourceFile(fileName, text, languageVersionOrOptions, true);
        trees.set(key, { text, file });
        parsedCount += 1;
        return file;
      },
    });
  };
  return {
    load() {
      const { root, parsed, rootNames } = checkedCatalogConfig(catalogRoot);
      const key = JSON.stringify(parsed.options);
      if (key !== optionsKey) {
        // Other options parse differently: start over.
        trees = new Map();
        optionsKey = key;
      }
      parsedCount = 0;
      const program = ts.createProgram({
        rootNames: [...rootNames],
        options: parsed.options,
        host: host(parsed.options),
      });
      memoizeResolutionModes(program);
      // Drop the trees of files no longer in the program (a program may ask for a file in two
      // module formats and keep one; both stay).
      const live = new Set(program.getSourceFiles().map((file) => file.fileName));
      for (const [name, tree] of trees) if (!live.has(tree.file.fileName)) trees.delete(name);
      return { loaded: loadedProgram(program, root, parsed), parsedFiles: parsedCount };
    },
  };
}
