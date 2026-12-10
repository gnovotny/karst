/**
 * Real-tsc typechecking for generated authoring surfaces. Shared by service
 * `legit-ts` and this package's dts suites. `skipLibCheck` is OFF so
 * diagnostics inside `karst-env.d.ts` are visible; third-party dependency
 * declarations (the TypeScript libs included) are neither checked nor reported.
 *
 * Each call builds a fresh program over a fresh root, so one case's declarations never reach
 * another's program. Only parsed files outside that root (TypeScript libs, dependency and
 * workspace declarations) are reused, and only when their text and parse settings are unchanged.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "@typescript/typescript6";

/** Virtual emitted declaration beside the source, so external type imports resolve normally. */
export const COLLECTION_AUTHORING_DECLARATION_PATH = fileURLToPath(
  new URL("../../../db/src/collection-authoring.d.ts", import.meta.url),
);
let collectionAuthoringDeclaration: string | undefined;

/** Typecheck the public declarations without following the database's runtime imports. */
export function createCollectionAuthoringCompilerHost(
  options: ts.CompilerOptions,
): ts.CompilerHost {
  if (collectionAuthoringDeclaration === undefined) {
    const result = ts.transpileDeclaration(
      readFileSync(new URL("../../../db/src/collection-authoring.ts", import.meta.url), "utf8"),
      {
        fileName: "collection-authoring.ts",
        reportDiagnostics: true,
        compilerOptions: { stripInternal: true },
      },
    );
    if ((result.diagnostics?.length ?? 0) > 0) {
      throw new TypeError(
        `collection declaration emit failed: ${formatDiagnostics(result.diagnostics ?? [])}`,
      );
    }
    collectionAuthoringDeclaration = result.outputText;
  }
  const declaration = collectionAuthoringDeclaration;
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (path) => path === COLLECTION_AUTHORING_DECLARATION_PATH || fileExists(path);
  host.readFile = (path) =>
    path === COLLECTION_AUTHORING_DECLARATION_PATH ? declaration : readFile(path);
  host.getSourceFile = (path, version, onError, fresh) =>
    path === COLLECTION_AUTHORING_DECLARATION_PATH
      ? ts.createSourceFile(path, declaration, version, false)
      : getSourceFile(path, version, onError, fresh);
  return host;
}

// The typecheck runs from a fresh /tmp project, not from a workspace package. Keep its generated
// Solid imports pinned to the repository's declaration snapshot without adding a runtime package
// install or changing the behavior of an installed project.
const TYPE_PATHS = {
  "solid-js": [
    fileURLToPath(new URL("../../../solid-kernel/types/solid/src/index.d.ts", import.meta.url)),
  ],
  "solid-js/internal": [
    fileURLToPath(new URL("../../../solid-kernel/types/solid/src/internal.d.ts", import.meta.url)),
  ],
  "@solidjs/signals": [
    fileURLToPath(new URL("../../../solid-kernel/types/signals/src/index.d.ts", import.meta.url)),
  ],
  "@solidjs/web": [
    fileURLToPath(
      new URL(
        "../../../client-compiler/node_modules/@solidjs/web/types/index.d.ts",
        import.meta.url,
      ),
    ),
  ],
  // The generated surfaces augment Solid's JSX namespace here (the `className` alias).
  "@solidjs/web/jsx-runtime": [
    fileURLToPath(
      new URL("../../../client-compiler/node_modules/@solidjs/web/types/jsx.d.ts", import.meta.url),
    ),
  ],
  "karst/db": [COLLECTION_AUTHORING_DECLARATION_PATH],
} as const;

/**
 * Process-wide parsed SourceFiles for files outside the per-call root, so each call stops
 * reparsing and rebinding the DOM/ES libs and Solid declarations. TypeScript's DocumentRegistry
 * shares SourceFiles across programs the same way. The key carries the requested compiler options
 * (binding reads some of them) and the parse options; the entry is reused only when the file's
 * current text is identical.
 */
const SHARED_SOURCE_FILES = new Map<
  string,
  { readonly text: string; readonly file: ts.SourceFile }
>();

function sharingCompilerHost(
  root: string,
  options: ts.CompilerOptions,
  settingsKey: string,
): ts.CompilerHost {
  const host = createCollectionAuthoringCompilerHost(options);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
    if (fileName.startsWith(rootPrefix) || shouldCreateNewSourceFile) {
      return getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
    }
    const text = host.readFile(fileName);
    if (text === undefined) {
      return getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
    }
    const parse =
      typeof languageVersionOrOptions === "object"
        ? {
            languageVersion: languageVersionOrOptions.languageVersion,
            impliedNodeFormat: languageVersionOrOptions.impliedNodeFormat,
            jsDocParsingMode: languageVersionOrOptions.jsDocParsingMode,
          }
        : { languageVersion: languageVersionOrOptions };
    const key = `${fileName}\0${settingsKey}\0${JSON.stringify(parse)}`;
    const cached = SHARED_SOURCE_FILES.get(key);
    if (cached !== undefined && cached.text === text) return cached.file;
    const file = ts.createSourceFile(fileName, text, languageVersionOrOptions, false);
    SHARED_SOURCE_FILES.set(key, { text, file });
    return file;
  };
  return host;
}

/** Third-party declarations are checked by their owning dependency lanes, not by these suites. */
function isDependencyFile(fileName: string): boolean {
  return fileName.includes(`${sep}node_modules${sep}`);
}

/** One authored file as written into the throwaway project root. */
export interface ProjectFile {
  readonly path: string;
  readonly text: string;
}

/**
 * Pinned minimal tsconfig for the generated-surface families (strict · noEmit · jsx=preserve).
 * `skipLibCheck` is intentionally OFF so diagnostics inside `karst-env.d.ts` are visible — that
 * is what these suites assert, and turning it on would make them vacuous.
 */
export const TYPECHECK_TSCONFIG = {
  compilerOptions: {
    strict: true,
    noEmit: true,
    jsx: "preserve",
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "bundler",
    paths: TYPE_PATHS,
    lib: ["ES2022", "DOM", "DOM.Iterable"],
    skipLibCheck: false,
    types: [],
  },
  include: ["**/*"],
} as const;

/**
 * Write `files` plus `dts` (as `karst-env.d.ts`) into a fresh temp root, typecheck with the
 * pinned compiler, and return its diagnostics plus workspace declaration diagnostics. Transitive
 * third-party declarations are checked by their owning dependency lanes and may not turn unrelated
 * author files red. The root is always removed.
 *
 * `tmpPrefix` only names the temp directory; it never reaches a diagnostic that callers assert on.
 *
 * `compilerOptionOverrides` layers onto {@link TYPECHECK_TSCONFIG}'s `compilerOptions` for one
 * call. Existing callers omit it and get the pinned classic-JSX config unchanged. A raw-source
 * consumer proof (real `<div className>` against Solid's own JSX namespace) needs
 * `jsxImportSource: "@solidjs/web"` — the automatic-runtime mode a real project's `tsconfig.json`
 * uses (`packages/cli/src/create-templates.ts`) — which the default classic mode does not read.
 */
export function typecheckProjectFiles(
  files: ReadonlyArray<ProjectFile>,
  dts: string,
  tmpPrefix = "typecheck-",
  compilerOptionOverrides?: Record<string, unknown>,
): readonly ts.Diagnostic[] {
  const root = mkdtempSync(join(tmpdir(), tmpPrefix));
  try {
    const config =
      compilerOptionOverrides === undefined
        ? TYPECHECK_TSCONFIG
        : {
            ...TYPECHECK_TSCONFIG,
            compilerOptions: { ...TYPECHECK_TSCONFIG.compilerOptions, ...compilerOptionOverrides },
          };
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config, null, 2) + "\n");
    writeFileSync(join(root, "karst-env.d.ts"), dts);
    for (const file of files) {
      const abs = join(root, file.path);
      mkdirSync(join(abs, ".."), { recursive: true });
      writeFileSync(abs, file.text);
    }

    const configPath = join(root, "tsconfig.json");
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    if (configFile.error) {
      return [configFile.error];
    }
    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
    const program = ts.createProgram({
      rootNames: parsed.fileNames,
      options: parsed.options,
      host: sharingCompilerHost(root, parsed.options, JSON.stringify(config.compilerOptions)),
    });
    // `getPreEmitDiagnostics(program)` restricted to the files whose diagnostics are kept. Checking
    // a dependency file (the DOM and ES libs included) only produced diagnostics this filter then
    // discarded, and it dominated each call.
    const kept = program.getSourceFiles().filter((file) => !isDependencyFile(file.fileName));
    const declarations = parsed.options.declaration === true || parsed.options.composite === true;
    const diagnostics: ts.Diagnostic[] = [
      ...program.getConfigFileParsingDiagnostics(),
      ...program.getOptionsDiagnostics(),
      ...kept.flatMap((file) => program.getSyntacticDiagnostics(file)),
      ...program.getGlobalDiagnostics(),
      ...kept.flatMap((file) => program.getSemanticDiagnostics(file)),
      ...(declarations ? kept.flatMap((file) => program.getDeclarationDiagnostics(file)) : []),
    ];
    return ts
      .sortAndDeduplicateDiagnostics(diagnostics)
      .filter(
        (diagnostic) =>
          diagnostic.file === undefined || !isDependencyFile(diagnostic.file.fileName),
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Render diagnostics for a failure message. `withCode` reproduces the two spellings that existed
 * before this module: legit-ts prefixed `TS<code>`, v01-profile-dts did not. Kept as an option
 * rather than unified, because these strings appear in `expect(...)` failure output that people
 * read, and silently changing them would be a diff nobody asked for.
 */
export function formatDiagnostics(
  diags: readonly ts.Diagnostic[],
  { withCode = true }: { withCode?: boolean } = {},
): string {
  return diags
    .map((d) => {
      const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n");
      const code = withCode ? `TS${d.code} ` : "";
      if (d.file && d.start !== undefined) {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
        return `${code}${d.file.fileName}:${line + 1}:${character + 1} ${msg}`;
      }
      return withCode ? `TS${d.code} ${msg}` : msg;
    })
    .join("\n");
}
