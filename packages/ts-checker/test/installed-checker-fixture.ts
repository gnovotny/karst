/**
 * Compiler fields of an installed verdict authority for each type checker: the
 * checkout Strada server over the real `typescript@6.0.3`, or the native tsrs executable the
 * `karst` package installs. `installedCheckerVerdicts` runs verdicts on a retained tsrs backend.
 */
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createInstalledCheckerVerdictBackendV1,
  INSTALLED_STRADA_COMPILER_VERSION,
  INSTALLED_TSRS_COMPILER_VERSION,
  INSTALLED_TSRS_VERSION,
  installedCheckerProjectDialectV1,
  STRADA_LSP_SERVER_REVISION,
  stradaLspServerSourcePath,
  type InstalledCheckerAuthorityV1,
  type InstalledCheckerVerdictBackendV1,
  type InstalledCheckerVerdictProofV1,
  type InstalledTypeCheckerV1,
  type Verdict,
  type VerdictInput,
} from "../src/index";
import { CSSTYPE_ROOT, SIGNALS_ROOT, SOLID_ROOT, WEB_ROOT } from "./installed-solid-fixture";

export const CHECKERS: readonly InstalledTypeCheckerV1[] = ["strada", "tsrs"];

const testRequire = createRequire(import.meta.url);
/** The real TypeScript 6 package behind the `@typescript/typescript6` shim; its `lib/` holds the libs. */
export const STRADA_PACKAGE_JSON = createRequire(
  testRequire.resolve("@typescript/typescript6"),
).resolve("typescript/package.json");
/** The release's tsrs, found from the `karst` package as the authority finds it. */
const TSRS_PACKAGE_JSON = createRequire(
  new URL("../../karst/package.json", import.meta.url),
).resolve("tsrs/package.json");
const tsrsLibc =
  process.platform !== "linux"
    ? ""
    : (process.report.getReport() as { header?: { glibcVersionRuntime?: unknown } }).header
          ?.glibcVersionRuntime === undefined
      ? "-musl"
      : "-gnu";
export const TSRS_EXECUTABLE = join(
  dirname(
    createRequire(TSRS_PACKAGE_JSON).resolve(
      `@tsrs/${process.platform}-${process.arch}${tsrsLibc}/package.json`,
    ),
  ),
  "tsrs",
);

/** Every authority field except the installed tree, its identity and the project dialect, per checker. */
export type CheckerCompilerFields = InstalledCheckerAuthorityV1 extends infer Authority
  ? Authority extends unknown
    ? Omit<
        Authority,
        | "installedRoot"
        | "dependencyIdentity"
        | "compilerIdentity"
        | "fileRoutes"
        | "projectDialect"
      >
    : never
  : never;

/** `compilerDirectory` overrides the Strada compiler package directory, whose `lib/` supplies the libs. */
export function checkerCompilerAuthority(
  checker: InstalledTypeCheckerV1,
  compilerDirectory: string = dirname(STRADA_PACKAGE_JSON),
): CheckerCompilerFields {
  const common = {
    revision: 2 as const,
    protocol: "lsp-stdio-v1" as const,
    compilerName: "typescript" as const,
  };
  if (checker === "tsrs") {
    return {
      ...common,
      checker,
      executableFile: TSRS_EXECUTABLE,
      tsrsVersion: INSTALLED_TSRS_VERSION,
      compilerVersion: INSTALLED_TSRS_COMPILER_VERSION,
    };
  }
  return {
    ...common,
    checker,
    executableFile: stradaLspServerSourcePath(),
    compilerDirectory,
    compilerVersion: INSTALLED_STRADA_COMPILER_VERSION,
    serverRevision: STRADA_LSP_SERVER_REVISION,
  };
}

/**
 * Verdicts from one retained installed tsrs backend over a temporary project whose `node_modules`
 * holds the workspace's Solid packages. Each verdict checks its files as created documents against
 * an empty accepted basis and abandons them, so one backend serves a whole test file. The project
 * and backend start on the first verdict.
 */
export function installedCheckerVerdicts(checker: InstalledTypeCheckerV1 = "tsrs"): Readonly<{
  verdict(input: VerdictInput): Promise<Verdict>;
  close(): Promise<void>;
}> {
  let root: string | undefined;
  const sha256 = (source: string) =>
    `sha256:${createHash("sha256").update(source).digest("hex")}` as const;
  let manifests = 0;
  const manifest = () => `sm1_b3:${(manifests += 1).toString(16).padStart(32, "0")}` as const;
  const open = async () => {
    root = mkdtempSync(join(tmpdir(), "karst-installed-verdict-"));
    const modules = join(root, "node_modules");
    mkdirSync(join(modules, "@solidjs"), { recursive: true });
    symlinkSync(SOLID_ROOT, join(modules, "solid-js"), "dir");
    symlinkSync(SIGNALS_ROOT, join(modules, "@solidjs", "signals"), "dir");
    // A copy, so `@solidjs/web` resolves `solid-js` from this project rather than from its store.
    cpSync(WEB_ROOT, join(modules, "@solidjs", "web"), { recursive: true });
    symlinkSync(CSSTYPE_ROOT, join(modules, "csstype"), "dir");
    const created = await createInstalledCheckerVerdictBackendV1({
      ...checkerCompilerAuthority(checker),
      installedRoot: root,
      dependencyIdentity: `b3:${"7".repeat(52)}`,
      compilerIdentity: "test-compiler",
      fileRoutes: false,
      projectDialect: installedCheckerProjectDialectV1(""),
    });
    if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
    const source = "export {};\n";
    const checked = await created.backend.open({
      sourceManifestId: manifest(),
      documents: [
        {
          path: "__basis__.ts",
          source,
          sourceSha256: sha256(source),
          componentTargets: [],
        },
      ],
    });
    if (checked.kind !== "checked" || !checked.verdict.ok) throw new Error(JSON.stringify(checked));
    const settled = await created.backend.settle(checked.candidate, "accepted");
    if (settled.kind !== "settled") throw new Error(JSON.stringify(settled.diagnostics));
    return { backend: created.backend, basis: checked.candidate };
  };
  let opened:
    | Promise<{ backend: InstalledCheckerVerdictBackendV1; basis: InstalledCheckerVerdictProofV1 }>
    | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const check = async (input: VerdictInput): Promise<Verdict> => {
    const { backend, basis } = await (opened ??= open());
    const paths = Object.keys(input.files).sort();
    const attempt = await backend.prepare({
      basis,
      sourceManifestId: manifest(),
      changes: paths.map((path) => ({
        kind: "created" as const,
        path,
        source: input.files[path]!,
        sourceSha256: sha256(input.files[path]!),
        componentTargets: input.componentTargets.filter((target) => target.path === path),
        ...(input.optimisticTargets?.[path] === undefined
          ? {}
          : { optimisticTargets: input.optimisticTargets[path] }),
      })),
      invalidation: { kind: "affected", paths },
    });
    if (attempt.kind !== "checked") throw new Error(JSON.stringify(attempt.diagnostics));
    const settled = await backend.settle(attempt.candidate, "abandoned");
    if (settled.kind !== "settled") throw new Error(JSON.stringify(settled.diagnostics));
    return attempt.verdict;
  };
  return Object.freeze({
    verdict(input: VerdictInput): Promise<Verdict> {
      // One check at a time: each prepares from the same accepted basis.
      const result = queue.then(() => check(input));
      queue = result.catch(() => undefined);
      return result;
    },
    async close() {
      try {
        if (opened !== undefined) await (await opened).backend.close();
      } finally {
        if (root !== undefined) rmSync(root, { recursive: true, force: true });
      }
    },
  });
}
