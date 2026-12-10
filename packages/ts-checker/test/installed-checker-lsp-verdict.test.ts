import { createHash } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LaunchInput, ProcessLauncher } from "@karst/os";
import { nodeProcessLauncher } from "@karst/os/node";
import { CSSTYPE_ROOT, SIGNALS_ROOT, SOLID_ROOT, WEB_ROOT } from "./installed-solid-fixture";
import {
  createInstalledCheckerVerdictBackendV1,
  INSTALLED_STRADA_COMPILER_VERSION,
  INSTALLED_TSRS_COMPILER_VERSION,
  installedCheckerAuthorityDescriptorV1,
  installedCheckerVerdictProofAuthorityV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerAuthorityV1,
  type InstalledCheckerVerdictBackendV1,
  type InstalledTypeCheckerV1,
  type VerdictDiagnostic,
} from "../src/index";
import { IMPLICIT_ANY_TS_CODES } from "../src/installed-checker-lsp-verdict";
import {
  CHECKERS,
  checkerCompilerAuthority,
  STRADA_PACKAGE_JSON,
  TSRS_EXECUTABLE,
} from "./installed-checker-fixture";

const TEST_DB_DECLARATION = [
  'export type CollectionFieldType = "text" | "number" | "boolean" | "date" | "blob";',
  "export interface CollectionField { readonly type: CollectionFieldType }",
  "export interface CollectionDeclaration<Name extends string, Fields> {",
  "  readonly name: Name;",
  "  readonly fields: Fields;",
  "}",
  "export declare function collection<Name extends string, Fields extends Record<string, CollectionField>>(",
  "  name: Name, fields: Fields,",
  "): CollectionDeclaration<Name, Fields>;",
  "export declare function find<Name extends string>(options: { readonly collection: Name }): Promise<readonly unknown[]>;",
  "",
].join("\n");
const TEST_DB_RUNTIME = [
  "export const collection = (name, fields) => Object.freeze({ name, fields });",
  "export const find = async () => [];",
  "",
].join("\n");
const TEST_PROJECT_DIALECT = "";

function sourceSha256(source: string): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(source).digest("hex")}`;
}

function manifestId(hex: string): `sm1_b3:${string}` {
  return `sm1_b3:${hex.repeat(32)}`;
}

/** A project root whose `node_modules` holds Solid and a test `karst` with `catalog` and `db`. */
function installedRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "karst-lsp-installed-"));
  const packageRoot = join(root, "node_modules", "karst");
  mkdirSync(packageRoot, { recursive: true });
  symlinkSync(SOLID_ROOT, join(root, "node_modules", "solid-js"), "dir");
  mkdirSync(join(root, "node_modules", "@solidjs"), { recursive: true });
  symlinkSync(SIGNALS_ROOT, join(root, "node_modules", "@solidjs", "signals"), "dir");
  cpSync(WEB_ROOT, join(root, "node_modules", "@solidjs", "web"), { recursive: true });
  symlinkSync(CSSTYPE_ROOT, join(root, "node_modules", "csstype"), "dir");
  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: "karst",
      version: "0.0.0-test",
      type: "module",
      exports: {
        "./catalog": { types: "./catalog.d.ts", import: "./catalog.js" },
        "./db": { types: "./db.d.ts", import: "./db.js" },
      },
    }),
  );
  writeFileSync(join(packageRoot, "catalog.js"), 'export const catalogVersion = "installed";\n');
  writeFileSync(
    join(packageRoot, "catalog.d.ts"),
    'export declare const catalogVersion: "installed";\n',
  );
  writeFileSync(join(packageRoot, "db.js"), TEST_DB_RUNTIME);
  writeFileSync(join(packageRoot, "db.d.ts"), TEST_DB_DECLARATION);
  return root;
}

function target(path: string, source: string, name: string) {
  return { path, name, declarationStart: source.indexOf(`export function ${name}`) };
}

const backends: InstalledCheckerVerdictBackendV1[] = [];
const roots: string[] = [];

function backendAuthority(
  checker: InstalledTypeCheckerV1,
  fileRoutes = false,
  compilerDirectory?: string,
): InstalledCheckerAuthorityV1 {
  const root = installedRoot();
  roots.push(root);
  return {
    ...checkerCompilerAuthority(checker, compilerDirectory),
    installedRoot: root,
    dependencyIdentity: `b3:${"7".repeat(52)}`,
    compilerIdentity: "test-compiler",
    fileRoutes,
    projectDialect: installedCheckerProjectDialectV1(TEST_PROJECT_DIALECT),
  };
}

/** A package whose declaration has an internal error: `skipLibCheck` keeps it out of verdicts. */
function malformedEcosystemBackendAuthority(
  checker: InstalledTypeCheckerV1,
): InstalledCheckerAuthorityV1 {
  const packageName = "malformed-ecosystem";
  const authority = backendAuthority(checker);
  const packageRoot = join(authority.installedRoot, "node_modules", packageName);
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: packageName,
      version: "1.0.0",
      types: "index.d.ts",
    }),
  );
  writeFileSync(
    join(packageRoot, "index.d.ts"),
    [
      "export declare const typed: number;",
      "export declare const internallyBroken: MissingInternalDeclaration;",
      "",
    ].join("\n"),
  );
  return authority;
}

const ROUTER_ROOT = realpathSync(
  join(import.meta.dirname, "../../catalog/node_modules/@solidjs/router"),
);

/** The installed `@solidjs/router` with its `.` and `./fs` roots, under file pages. */
function routerFsBackendAuthority(checker: InstalledTypeCheckerV1): InstalledCheckerAuthorityV1 {
  const authority = backendAuthority(checker, true);
  cpSync(ROUTER_ROOT, join(authority.installedRoot, "node_modules", "@solidjs", "router"), {
    recursive: true,
  });
  return authority;
}

async function backend(checker: InstalledTypeCheckerV1): Promise<InstalledCheckerVerdictBackendV1> {
  const authority = backendAuthority(checker);
  const descriptor = installedCheckerAuthorityDescriptorV1(authority);
  const descriptorCopy = descriptor.bytes;
  descriptorCopy[0] = 0;
  const descriptorText = new TextDecoder().decode(descriptor.bytes);
  expect(descriptorText).toContain(`"checker":"${checker}"`);
  expect(descriptorText).toContain(`"compilerVersion":"${authority.compilerVersion}"`);
  const result = await createInstalledCheckerVerdictBackendV1(authority);
  if (result.kind !== "ready") throw new Error(JSON.stringify(result.diagnostics));
  expect(result.kind).toBe("ready");
  expect(result.backend.authorityId).toBe(descriptor.authorityId);
  expect(result.work).toMatchObject({
    // tsrs also runs its one program-wide configuration check.
    processesStarted: checker === "tsrs" ? 2 : 1,
    initializeRequestsStarted: 1,
    initializeRequestsCompleted: 1,
  });
  // The dialect, the CSS-module, server-only, process.env and import.meta.env declarations, and
  // tsconfig.json; this authority has no file-pages roster or untyped URL import.
  expect(result.work.configurationFilesCompleted).toBe(6);
  backends.push(result.backend);
  return result.backend;
}

/** A backend that opened and accepted `documents`; a `.tsx` document targets its `App`. */
async function acceptedBackend(checker: InstalledTypeCheckerV1, documents: Record<string, string>) {
  const installedChecker = await backend(checker);
  const opening = await installedChecker.open({
    sourceManifestId: manifestId("1"),
    documents: Object.entries(documents)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([path, source]) => ({
        path,
        source,
        sourceSha256: sourceSha256(source),
        componentTargets: path.endsWith(".tsx") ? [target(path, source, "App")] : [],
      })),
  });
  if (opening.kind !== "checked" || !opening.verdict.ok) throw new Error(JSON.stringify(opening));
  expect(await installedChecker.settle(opening.candidate, "accepted")).toMatchObject({
    kind: "settled",
  });
  return { installedChecker, basis: opening.candidate };
}

function sourceChange(kind: "created" | "changed", path: string, source: string) {
  return {
    kind,
    path,
    source,
    sourceSha256: sourceSha256(source),
    componentTargets: path.endsWith(".tsx") ? [target(path, source, "App")] : [],
  };
}

afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe.each(CHECKERS)("retained installed %s LSP verdict backend", (checker) => {
  it("uses the injected launcher for the authority executable and preserves its verdict", async () => {
    const authority = backendAuthority(checker);
    const launches: LaunchInput[] = [];
    const recordingLauncher: ProcessLauncher = Object.freeze({
      launch(input: LaunchInput) {
        launches.push(input);
        return nodeProcessLauncher.launch(input);
      },
      signal(processId: number, signal: NodeJS.Signals) {
        return nodeProcessLauncher.signal(processId, signal);
      },
    });
    const defaultAttempt = await createInstalledCheckerVerdictBackendV1(authority);
    if (defaultAttempt.kind !== "ready") {
      throw new Error(JSON.stringify(defaultAttempt.diagnostics));
    }
    backends.push(defaultAttempt.backend);
    const injectedAttempt = await createInstalledCheckerVerdictBackendV1(
      authority,
      undefined,
      recordingLauncher,
    );
    if (injectedAttempt.kind !== "ready") {
      throw new Error(JSON.stringify(injectedAttempt.diagnostics));
    }
    backends.push(injectedAttempt.backend);

    const source = "export const answer: number = 42;\n";
    const input = {
      sourceManifestId: manifestId("d"),
      documents: [
        {
          path: "app.ts",
          source,
          sourceSha256: sourceSha256(source),
          componentTargets: [],
        },
      ],
    };
    const baseline = await defaultAttempt.backend.open(input);
    const injected = await injectedAttempt.backend.open(input);
    expect(baseline.kind).toBe("checked");
    expect(injected.kind).toBe("checked");
    if (baseline.kind !== "checked" || injected.kind !== "checked") return;
    expect({ ok: injected.verdict.ok, diagnostics: injected.verdict.diagnostics }).toEqual({
      ok: baseline.verdict.ok,
      diagnostics: baseline.verdict.diagnostics,
    });

    expect(launches).toHaveLength(checker === "tsrs" ? 2 : 1);
    if (checker === "tsrs") {
      expect(launches[0]).toMatchObject({
        program: { kind: "executable", path: authority.executableFile },
        args: ["-p", expect.stringMatching(/tsconfig\.json$/u), "--noEmit", "--pretty", "false"],
      });
    }
    expect(launches.at(-1)).toMatchObject(
      authority.checker !== "strada"
        ? {
            program: { kind: "executable", path: authority.executableFile },
            args: ["--lsp", "--stdio"],
          }
        : {
            program: { kind: "runtime-script", path: authority.executableFile },
            args: ["--compiler-directory", authority.compilerDirectory],
          },
    );
  });

  it("issues a check's diagnostic queries together", async () => {
    const authority = backendAuthority(checker);
    const diagnosticIds = new Set<number>();
    let inFlight = 0;
    let maxInFlight = 0;
    const launcher: ProcessLauncher = Object.freeze({
      launch(input: LaunchInput) {
        const launched = nodeProcessLauncher.launch(input);
        if (input.stdin !== "pipe") return launched;
        const stdin = launched.stdin!;
        const write = stdin.write.bind(stdin) as (chunk: unknown, ...rest: unknown[]) => boolean;
        stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
          const text = String(chunk);
          const id = /"id":(\d+),"method":"textDocument\/diagnostic"/u.exec(text)?.[1];
          if (id !== undefined) {
            diagnosticIds.add(Number(id));
            maxInFlight = Math.max(maxInFlight, ++inFlight);
          }
          return write(chunk, ...rest);
        }) as typeof stdin.write;
        launched.stdout!.on("data", (chunk: Buffer) => {
          for (const match of chunk.toString("utf8").matchAll(/"id":(\d+)/gu)) {
            if (diagnosticIds.delete(Number(match[1]))) inFlight -= 1;
          }
        });
        return launched;
      },
      signal(processId: number, signal: NodeJS.Signals) {
        return nodeProcessLauncher.signal(processId, signal);
      },
    });
    const attempt = await createInstalledCheckerVerdictBackendV1(authority, undefined, launcher);
    if (attempt.kind !== "ready") throw new Error(JSON.stringify(attempt.diagnostics));
    backends.push(attempt.backend);
    const documents = ["a.ts", "b.ts"].map((path) => {
      const source = `export const ${path[0]}: number = 1;\n`;
      return { path, source, sourceSha256: sourceSha256(source), componentTargets: [] };
    });
    const opened = await attempt.backend.open({ sourceManifestId: manifestId("e"), documents });
    expect(opened.kind).toBe("checked");
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });

  it("checks a candidate-wide declaration before same-edit use and restores it after refusal", async () => {
    const installedChecker = await backend(checker);
    const acceptedSource = 'export const key: keyof KarstCollectionRegistry = "users";\n';
    const users =
      "interface KarstCollectionRegistry { readonly users: { readonly name: string } }\n";
    const tasks =
      "interface KarstCollectionRegistry { readonly tasks: { readonly title: string } }\n";
    const declaration = (source: string) => ({ source, sourceSha256: sourceSha256(source) });
    const opening = await installedChecker.open({
      sourceManifestId: manifestId("1"),
      documents: [
        {
          path: "app.ts",
          source: acceptedSource,
          sourceSha256: sourceSha256(acceptedSource),
          componentTargets: [],
        },
      ],
      collectionDeclaration: declaration(users),
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(opening.verdict.ok, JSON.stringify(opening.verdict.diagnostics)).toBe(true);
    expect(
      installedCheckerVerdictProofAuthorityV1(opening.candidate)?.collectionDeclarationSha256,
    ).toBe(sourceSha256(users));
    expect(await installedChecker.settle(opening.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });

    const stale = await installedChecker.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("2"),
      changes: [],
      invalidation: { kind: "complete" },
      collectionDeclaration: declaration(tasks),
    });
    expect(stale.kind).toBe("checked");
    if (stale.kind !== "checked") return;
    expect(stale.verdict.ok).toBe(false);
    expect(stale.verdict.diagnostics).toContainEqual(
      expect.objectContaining({ file: "app.ts", tsCode: 2322 }),
    );
    expect(stale.candidate.queriedPaths).toEqual(["app.ts"]);
    expect(await installedChecker.settle(stale.candidate, "abandoned")).toMatchObject({
      kind: "settled",
    });

    const sameEdit = 'export const key: keyof KarstCollectionRegistry = "tasks";\n';
    const next = await installedChecker.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("3"),
      changes: [
        {
          kind: "changed",
          path: "app.ts",
          source: sameEdit,
          sourceSha256: sourceSha256(sameEdit),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "complete" },
      collectionDeclaration: declaration(tasks),
    });
    expect(next.kind).toBe("checked");
    if (next.kind !== "checked") return;
    expect(next.verdict.ok, JSON.stringify(next.verdict.diagnostics)).toBe(true);
    expect(next.candidate.collectionDeclarationSha256).toBe(sourceSha256(tasks));
  });

  it("checks installed collection declarations on cold and warm source without projecting globals", async () => {
    const created = await backend(checker);
    const accepted = [
      'import { collection, find } from "karst/db";',
      'export const Tasks = collection("tasks", { title: { type: "text" } });',
      'export async function rows() { return find({ collection: "tasks" }); }',
      "",
    ].join("\n");
    const opening = await created.open({
      sourceManifestId: manifestId("1"),
      documents: [
        {
          path: "app.ts",
          source: accepted,
          sourceSha256: sourceSha256(accepted),
          componentTargets: [],
        },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(opening.verdict.ok, JSON.stringify(opening.verdict.diagnostics)).toBe(true);
    expect(await created.settle(opening.candidate, "accepted")).toMatchObject({ kind: "settled" });

    const invalidField = accepted.replace('type: "text"', 'type: "missing"');
    const checked = await created.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("2"),
      changes: [
        {
          kind: "changed",
          path: "app.ts",
          source: invalidField,
          sourceSha256: sourceSha256(invalidField),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: ["app.ts"] },
    });
    expect(checked.kind).toBe("checked");
    if (checked.kind !== "checked") return;
    expect(checked.verdict.ok).toBe(false);
    expect(checked.verdict.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ tsCode: 2322, file: "app.ts" })]),
    );
    expect(checked.work.sourceHashesStarted).toBe(1);
    expect(await created.settle(checked.candidate, "abandoned")).toMatchObject({ kind: "settled" });
  });

  it("refuses an exported type name that no installed or generated declaration owns", async () => {
    const created = await backend(checker);
    const source = [
      'import { collection, find } from "karst/db";',
      'export const Tasks = collection("tasks", { title: { type: "text" } });',
      'export async function row(value: Task) { return find({ collection: "tasks" }); }',
      "",
    ].join("\n");
    const opening = await created.open({
      sourceManifestId: manifestId("3"),
      documents: [
        {
          path: "app.ts",
          source,
          sourceSha256: sourceSha256(source),
          componentTargets: [],
        },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(opening.verdict.ok).toBe(false);
    expect(opening.verdict.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ tsCode: 2304, file: "app.ts" })]),
    );
  });

  it("removes an abandoned created document without querying the accepted roster", async () => {
    const created = await backend(checker);
    const acceptedSource = "export const value = 1;\n";
    const opening = await created.open({
      sourceManifestId: manifestId("8"),
      documents: [
        {
          path: "app.ts",
          source: acceptedSource,
          sourceSha256: sourceSha256(acceptedSource),
          componentTargets: [],
        },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(opening.verdict.ok, JSON.stringify(opening.verdict.diagnostics)).toBe(true);
    expect(await created.settle(opening.candidate, "accepted")).toMatchObject({ kind: "settled" });

    const transientSource = "export const transient = true;\n";
    const candidate = await created.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("9"),
      changes: [
        {
          kind: "created",
          path: "transient.ts",
          source: transientSource,
          sourceSha256: sourceSha256(transientSource),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: ["transient.ts"] },
    });
    expect(candidate.kind).toBe("checked");
    if (candidate.kind !== "checked") return;
    expect(candidate.verdict.ok, JSON.stringify(candidate.verdict.diagnostics)).toBe(true);
    const abandoned = await created.settle(candidate.candidate, "abandoned");
    expect(abandoned).toMatchObject({ kind: "settled", work: { lspRequestsStarted: 0 } });

    // The abandoned file is still installed, yet against the accepted roster it is created again.
    const recreatedSource = "export const transient = false;\n";
    const recreated = await created.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("b"),
      changes: [sourceChange("created", "transient.ts", recreatedSource)],
      invalidation: { kind: "affected", paths: ["transient.ts"] },
    });
    expect(recreated.kind).toBe("checked");
    if (recreated.kind !== "checked") return;
    expect(recreated.verdict.ok, JSON.stringify(recreated.verdict.diagnostics)).toBe(true);
    expect(recreated.work).toMatchObject({ documentsChanged: 1, diagnosticQueriesStarted: 1 });
    expect(await created.settle(recreated.candidate, "abandoned")).toMatchObject({
      kind: "settled",
      work: { lspRequestsStarted: 0 },
    });

    // A successor that does not create it removes it before its own check.
    const staleUse = 'import { transient } from "./transient";\nexport const value = transient;\n';
    const checked = await created.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("a"),
      changes: [
        {
          kind: "changed",
          path: "app.ts",
          source: staleUse,
          sourceSha256: sourceSha256(staleUse),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: ["app.ts"] },
    });
    expect(checked.kind).toBe("checked");
    if (checked.kind !== "checked") return;
    expect(checked.verdict.ok).toBe(false);
    expect(checked.verdict.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ tsCode: 2307, file: "app.ts" })]),
    );
    expect(checked.work).toMatchObject({ documentsDeleted: 1, diagnosticQueriesStarted: 1 });
  });

  it("writes a successor over the path an abandoned candidate left installed, as a fresh backend checks it", async () => {
    const app = (width: string) =>
      `export function App() { return <div style={{ width: ${width} }} />; }\n`;
    const { installedChecker, basis } = await acceptedBackend(checker, {
      "app.tsx": app('"1px"'),
    });
    const abandoned = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("2"),
      changes: [sourceChange("changed", "app.tsx", app('"2px"'))],
      invalidation: { kind: "affected", paths: ["app.tsx"] },
    });
    expect(abandoned.kind).toBe("checked");
    if (abandoned.kind !== "checked") return;
    expect(abandoned.verdict.ok, JSON.stringify(abandoned.verdict.diagnostics)).toBe(true);
    const settled = await installedChecker.settle(abandoned.candidate, "abandoned");
    expect(settled).toMatchObject({
      kind: "settled",
      work: { lspRequestsStarted: 0, documentsChanged: 0 },
    });

    const successorInput = {
      sourceManifestId: manifestId("3"),
      changes: [sourceChange("changed", "app.tsx", app("2"))],
      invalidation: { kind: "affected", paths: ["app.tsx"] },
    } as const;
    const successor = await installedChecker.prepare({ basis, ...successorInput });
    expect(successor.kind).toBe("checked");
    if (successor.kind !== "checked") return;
    // Its document and witness helper, and their two queries: nothing restored first.
    expect(successor.work).toMatchObject({ diagnosticQueriesStarted: 2, documentsChanged: 2 });

    const fresh = await acceptedBackend(checker, { "app.tsx": app('"1px"') });
    const freshSuccessor = await fresh.installedChecker.prepare({
      basis: fresh.basis,
      ...successorInput,
    });
    expect(freshSuccessor.kind).toBe("checked");
    if (freshSuccessor.kind !== "checked") return;
    expect(successor.verdict.ok).toBe(false);
    expect(successor.verdict.diagnostics).toEqual(freshSuccessor.verdict.diagnostics);
    expect(successor.verdict.diagnostics).toContainEqual(
      expect.objectContaining({ code: "KST_TYPE_ERROR", file: "app.tsx" }),
    );
  });

  it("restores and re-queries an abandoned path the successor does not overwrite before its check", async () => {
    const a = "export const value: number = 1;\n";
    const b = (name: string) =>
      `import { value } from "./a";\nexport const ${name}: number = value * 2;\n`;
    const { installedChecker, basis } = await acceptedBackend(checker, {
      "a.ts": a,
      "b.ts": b("doubled"),
    });
    const broken = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("2"),
      changes: [sourceChange("changed", "a.ts", 'export const value: string = "one";\n')],
      invalidation: { kind: "affected", paths: ["a.ts", "b.ts"] },
    });
    expect(broken.kind).toBe("checked");
    if (broken.kind !== "checked") return;
    expect(broken.verdict.ok).toBe(false);
    expect(broken.verdict.diagnostics).toContainEqual(expect.objectContaining({ file: "b.ts" }));
    expect(await installedChecker.settle(broken.candidate, "abandoned")).toMatchObject({
      kind: "settled",
      work: { lspRequestsStarted: 0 },
    });

    const successor = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("3"),
      changes: [sourceChange("changed", "b.ts", b("twice"))],
      invalidation: { kind: "affected", paths: ["b.ts"] },
    });
    expect(successor.kind).toBe("checked");
    if (successor.kind !== "checked") return;
    expect(successor.verdict.ok, JSON.stringify(successor.verdict.diagnostics)).toBe(true);
    // The restored a.ts is queried, then b.ts.
    expect(successor.work).toMatchObject({ diagnosticQueriesStarted: 2, documentsChanged: 2 });
    expect(successor.candidate.queriedPaths).toEqual(["b.ts"]);
  });

  it("checks a successor on a verdict-ok pending candidate, which it supersedes; the chain settles as one", async () => {
    const a = (type: string, value: string) => `export const value: ${type} = ${value};\n`;
    const b = (name: string) =>
      `import { value } from "./a";\nexport const ${name}: number = value * 2;\n`;
    const { installedChecker, basis } = await acceptedBackend(checker, {
      "a.ts": a("number", "1"),
      "b.ts": b("doubled"),
    });
    const first = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("2"),
      changes: [sourceChange("changed", "a.ts", a("number", "2"))],
      invalidation: { kind: "affected", paths: ["a.ts"] },
    });
    expect(first.kind).toBe("checked");
    if (first.kind !== "checked") return;
    expect(first.verdict.ok, JSON.stringify(first.verdict.diagnostics)).toBe(true);
    // On the pending candidate's documents: only its own change is sent and queried, and the
    // proof observes every path the chain touched.
    const second = await installedChecker.prepare({
      basis: first.candidate,
      sourceManifestId: manifestId("3"),
      changes: [sourceChange("changed", "b.ts", b("twice"))],
      invalidation: { kind: "affected", paths: ["b.ts"] },
    });
    expect(second.kind).toBe("checked");
    if (second.kind !== "checked") return;
    expect(second.verdict.ok, JSON.stringify(second.verdict.diagnostics)).toBe(true);
    expect(second.candidate.queriedPaths).toEqual(["b.ts"]);
    expect(second.work).toMatchObject({ documentsChanged: 1, diagnosticQueriesStarted: 1 });
    expect(
      installedCheckerVerdictProofAuthorityV1(second.candidate)?.sourceObservations.map(
        (row) => row.path,
      ),
    ).toEqual(["a.ts", "b.ts"]);
    const broken = await installedChecker.prepare({
      basis: second.candidate,
      sourceManifestId: manifestId("4"),
      changes: [sourceChange("changed", "a.ts", a("string", '"one"'))],
      invalidation: { kind: "affected", paths: ["a.ts", "b.ts"] },
    });
    expect(broken.kind).toBe("checked");
    if (broken.kind !== "checked") return;
    expect(broken.verdict.ok).toBe(false);
    expect(broken.verdict.diagnostics).toContainEqual(expect.objectContaining({ file: "b.ts" }));
    // Abandoned, the chain restores both paths: the next successor of the accepted proof writes
    // them back and each queries diagnostic-free.
    expect(await installedChecker.settle(broken.candidate, "abandoned")).toMatchObject({
      kind: "settled",
    });
    const restored = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("5"),
      changes: [],
      invalidation: { kind: "affected", paths: ["b.ts"] },
    });
    expect(restored.kind).toBe("checked");
    if (restored.kind !== "checked") return;
    expect(restored.verdict.ok, JSON.stringify(restored.verdict.diagnostics)).toBe(true);
    expect(restored.work).toMatchObject({ documentsChanged: 2, diagnosticQueriesStarted: 3 });
    // A superseded candidate can no longer settle.
    expect(await installedChecker.settle(first.candidate, "abandoned")).toMatchObject({
      kind: "held",
    });
  });

  it("puts the accepted document back under a chained step's preflight-refused change, so an abandoned chain leaves none of its documents installed", async () => {
    const escaped = '/// <reference types="../../outside" />\nexport const value = 3;\n';
    const accepted = { "a.ts": "export const value: number = 1;\n" };
    const { installedChecker, basis } = await acceptedBackend(checker, accepted);
    const first = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("2"),
      changes: [
        sourceChange("changed", "a.ts", 'export const value: string = "one";\n'),
        sourceChange("created", "c.ts", "export const c = 1;\n"),
      ],
      invalidation: { kind: "affected", paths: ["a.ts", "c.ts"] },
    });
    expect(first.kind).toBe("checked");
    if (first.kind !== "checked") return;
    expect(first.verdict.ok, JSON.stringify(first.verdict.diagnostics)).toBe(true);
    // Both of the step's documents fail preflight: never installed, and not the first step's.
    const refused = await installedChecker.prepare({
      basis: first.candidate,
      sourceManifestId: manifestId("3"),
      changes: [sourceChange("changed", "a.ts", escaped), sourceChange("changed", "c.ts", escaped)],
      invalidation: { kind: "affected", paths: ["a.ts", "c.ts"] },
    });
    expect(refused.kind).toBe("checked");
    if (refused.kind !== "checked") return;
    expect(refused.verdict.ok).toBe(false);
    expect(await installedChecker.settle(refused.candidate, "abandoned")).toMatchObject({
      kind: "settled",
    });
    // A check from the accepted proof reads `a.ts` as a number and finds no `c.ts`, as a fresh
    // backend does.
    const successorInput = {
      sourceManifestId: manifestId("4"),
      changes: [
        sourceChange(
          "created",
          "use.ts",
          'import { value } from "./a";\nimport { c } from "./c";\nexport const s: string = value;\nexport const n: number = c;\n',
        ),
      ],
      invalidation: { kind: "affected", paths: ["use.ts"] },
    } as const;
    const successor = await installedChecker.prepare({ basis, ...successorInput });
    const fresh = await acceptedBackend(checker, accepted);
    const freshSuccessor = await fresh.installedChecker.prepare({
      basis: fresh.basis,
      ...successorInput,
    });
    expect(successor.kind).toBe("checked");
    expect(freshSuccessor.kind).toBe("checked");
    if (successor.kind !== "checked" || freshSuccessor.kind !== "checked") return;
    expect(freshSuccessor.verdict.ok).toBe(false);
    expect(successor.verdict.diagnostics).toEqual(freshSuccessor.verdict.diagnostics);
  });

  it("keeps a witness helper that a preflight-refused path's installed document still imports", async () => {
    const app = "export function App() { return <div />; }\n";
    const plain = (value: number) =>
      sourceChange("changed", "b.tsx", `export const z = ${value};\n`);
    const successorInput = {
      sourceManifestId: manifestId("3"),
      changes: [{ ...plain(2), componentTargets: [] }],
      invalidation: { kind: "complete" },
    } as const;
    // a.tsx and b.tsx share one helper; N refuses a.tsx at preflight, so disk keeps the accepted
    // a.tsx, while b.tsx drops its targets.
    const { installedChecker, basis } = await acceptedBackend(checker, {
      "a.tsx": app,
      "b.tsx": app,
    });
    const refused = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("2"),
      changes: [
        {
          ...sourceChange(
            "changed",
            "a.tsx",
            '/// <reference types="../../outside" />\nexport const x = 1;\n',
          ),
          componentTargets: [],
        },
        { ...plain(1), componentTargets: [] },
      ],
      invalidation: { kind: "affected", paths: ["a.tsx", "b.tsx"] },
    });
    expect(refused.kind).toBe("checked");
    if (refused.kind !== "checked") return;
    expect(refused.verdict.diagnostics).toEqual([
      expect.objectContaining({ code: "KST_TYPE_ERROR", file: "a.tsx" }),
    ]);
    expect(await installedChecker.settle(refused.candidate, "abandoned")).toMatchObject({
      kind: "settled",
    });

    const successor = await installedChecker.prepare({ basis, ...successorInput });
    expect(successor.kind).toBe("checked");
    if (successor.kind !== "checked") return;
    const fresh = await acceptedBackend(checker, { "a.tsx": app, "b.tsx": app });
    const freshSuccessor = await fresh.installedChecker.prepare({
      basis: fresh.basis,
      ...successorInput,
    });
    expect(freshSuccessor.kind).toBe("checked");
    if (freshSuccessor.kind !== "checked") return;
    expect(successor.verdict.ok, JSON.stringify(successor.verdict.diagnostics)).toBe(true);
    expect(successor.verdict.diagnostics).toEqual(freshSuccessor.verdict.diagnostics);
  });

  it("restores or overwrites a path an abandoned candidate deleted", async () => {
    const x = (value: number) => `export const x: number = ${value};\n`;
    const use = (expression: string) =>
      `import { x } from "./x";\nexport const y: number = ${expression};\n`;
    const { installedChecker, basis } = await acceptedBackend(checker, {
      "use.ts": use("x"),
      "x.ts": x(1),
    });
    const abandon = async (attempt: Awaited<ReturnType<typeof installedChecker.prepare>>) => {
      expect(attempt.kind).toBe("checked");
      if (attempt.kind !== "checked") throw new Error(JSON.stringify(attempt));
      expect(await installedChecker.settle(attempt.candidate, "abandoned")).toMatchObject({
        kind: "settled",
        work: { lspRequestsStarted: 0 },
      });
      return attempt;
    };
    const deleted = await abandon(
      await installedChecker.prepare({
        basis,
        sourceManifestId: manifestId("2"),
        changes: [{ kind: "deleted", path: "x.ts" }],
        invalidation: { kind: "affected", paths: ["use.ts"] },
      }),
    );
    expect(deleted.verdict.diagnostics).toContainEqual(
      expect.objectContaining({ file: "use.ts", tsCode: 2307 }),
    );

    // Left alone: x.ts is written back and re-queried before use.ts is checked.
    const restored = await abandon(
      await installedChecker.prepare({
        basis,
        sourceManifestId: manifestId("3"),
        changes: [sourceChange("changed", "use.ts", use("x + 1"))],
        invalidation: { kind: "affected", paths: ["use.ts"] },
      }),
    );
    expect(restored.verdict.ok, JSON.stringify(restored.verdict.diagnostics)).toBe(true);
    expect(restored.work).toMatchObject({ documentsCreated: 1, diagnosticQueriesStarted: 2 });

    await abandon(
      await installedChecker.prepare({
        basis,
        sourceManifestId: manifestId("4"),
        changes: [
          sourceChange("changed", "use.ts", "export const y: number = 3;\n"),
          { kind: "deleted", path: "x.ts" },
        ],
        invalidation: { kind: "affected", paths: ["use.ts"] },
      }),
    );

    // Overwritten: the changed x.ts is created over the deleted one, with nothing restored.
    const overwritten = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("5"),
      changes: [
        sourceChange("changed", "use.ts", use("x * 2")),
        sourceChange("changed", "x.ts", x(2)),
      ],
      invalidation: { kind: "affected", paths: ["use.ts", "x.ts"] },
    });
    expect(overwritten.kind).toBe("checked");
    if (overwritten.kind !== "checked") return;
    expect(overwritten.verdict.ok, JSON.stringify(overwritten.verdict.diagnostics)).toBe(true);
    expect(overwritten.work).toMatchObject({
      documentsCreated: 1,
      documentsChanged: 1,
      diagnosticQueriesStarted: 2,
    });
  });

  it("restores an abandoned path before a successor whose change to it fails preflight", async () => {
    const { installedChecker, basis } = await acceptedBackend(checker, {
      "app.ts": "export const value: number = 1;\n",
    });
    const changed = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("2"),
      changes: [sourceChange("changed", "app.ts", "export const value: number = 2;\n")],
      invalidation: { kind: "affected", paths: ["app.ts"] },
    });
    expect(changed.kind).toBe("checked");
    if (changed.kind !== "checked") return;
    expect(await installedChecker.settle(changed.candidate, "abandoned")).toMatchObject({
      kind: "settled",
      work: { lspRequestsStarted: 0 },
    });

    const escaped = '/// <reference types="../../outside" />\nexport const value = 3;\n';
    const refused = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("3"),
      changes: [sourceChange("changed", "app.ts", escaped)],
      invalidation: { kind: "affected", paths: ["app.ts"] },
    });
    expect(refused.kind).toBe("checked");
    if (refused.kind !== "checked") return;
    expect(refused.verdict.diagnostics).toEqual([
      expect.objectContaining({ code: "KST_TYPE_ERROR", fault: "user" }),
    ]);
    // The refused source is never installed, so the accepted app.ts is written back and re-queried.
    expect(refused.work).toMatchObject({ documentsChanged: 1, diagnosticQueriesStarted: 1 });
    expect(await installedChecker.settle(refused.candidate, "abandoned")).toMatchObject({
      kind: "settled",
      work: { lspRequestsStarted: 0 },
    });

    const used = 'import { value } from "./app";\nexport const same: 1 = value;\n';
    const successor = await installedChecker.prepare({
      basis,
      sourceManifestId: manifestId("4"),
      changes: [sourceChange("created", "use.ts", used)],
      invalidation: { kind: "affected", paths: ["use.ts"] },
    });
    expect(successor.kind).toBe("checked");
    if (successor.kind !== "checked") return;
    // `value` is the accepted `number`, not 1 or 2: the refusal left nothing stale to restore.
    expect(successor.verdict.diagnostics).toEqual([
      expect.objectContaining({ file: "use.ts", tsCode: 2322 }),
    ]);
    expect(successor.work).toMatchObject({ documentsChanged: 0, diagnosticQueriesStarted: 1 });
  });

  it("skips standalone ecosystem declaration errors while checking authored use", async () => {
    const created = await createInstalledCheckerVerdictBackendV1(
      malformedEcosystemBackendAuthority(checker),
    );
    expect(created.kind).toBe("ready");
    if (created.kind !== "ready") return;
    backends.push(created.backend);

    const accepted = [
      'import { typed } from "malformed-ecosystem";',
      "export const value: number = typed;",
      "",
    ].join("\n");
    const opening = await created.backend.open({
      sourceManifestId: manifestId("d"),
      documents: [
        {
          path: "app.ts",
          source: accepted,
          sourceSha256: sourceSha256(accepted),
          componentTargets: [],
        },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(opening.verdict.ok, JSON.stringify(opening.verdict.diagnostics)).toBe(true);
    expect(await created.backend.settle(opening.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });

    const misuse = [
      'import { typed } from "malformed-ecosystem";',
      "export const value: string = typed;",
      "",
    ].join("\n");
    const timingChannel = channel("karst.installed.measurement.v1");
    const timingRows: unknown[] = [];
    const observe = (row: unknown): void => {
      if ((row as { kind?: unknown })?.kind === "checker-candidate-verdict") timingRows.push(row);
    };
    timingChannel.subscribe(observe);
    let checked: Awaited<ReturnType<InstalledCheckerVerdictBackendV1["prepare"]>>;
    try {
      checked = await created.backend.prepare({
        basis: opening.candidate,
        sourceManifestId: manifestId("e"),
        changes: [
          {
            kind: "changed",
            path: "app.ts",
            source: misuse,
            sourceSha256: sourceSha256(misuse),
            componentTargets: [],
          },
        ],
        invalidation: { kind: "affected", paths: ["app.ts"] },
      });
    } finally {
      timingChannel.unsubscribe(observe);
    }
    expect(checked.kind).toBe("checked");
    expect(timingRows).toHaveLength(1);
    expect(timingRows[0]).toMatchObject({
      kind: "checker-candidate-verdict",
      sourceManifestId: manifestId("e"),
      outcome: "checked",
      verdictOk: false,
      diagnosticCount: 1,
      diagnosticResponses: expect.any(Number),
      durationMs: expect.any(Number),
    });
    const timing = timingRows[0] as { diagnosticResponses: number; durationMs: number };
    expect(timing.diagnosticResponses).toBeGreaterThan(0);
    expect(timing.durationMs).toBeGreaterThan(0);
    expect(JSON.stringify(timingRows[0])).not.toContain(misuse);
    if (checked.kind === "checked") {
      expect(checked.verdict).toMatchObject({
        ok: false,
        diagnostics: [{ code: "KST_TYPE_ERROR", fault: "user", file: "app.ts" }],
      });
    }
  });

  it("types a canonical stylesheet side-effect import and the server-only marker through fixed authority input", async () => {
    const authority = backendAuthority(checker);
    const descriptor = new TextDecoder().decode(
      installedCheckerAuthorityDescriptorV1(authority).bytes,
    );
    expect(descriptor).toContain('"cssModuleDeclaration"');
    expect(descriptor).toContain('"serverOnlyDeclaration"');
    const created = await createInstalledCheckerVerdictBackendV1(authority);
    expect(created.kind).toBe("ready");
    if (created.kind !== "ready") return;
    backends.push(created.backend);
    const source = [
      'import "server-only";',
      'import "./styles.css";',
      "export function App() { return <main>ok</main>; }",
      "",
    ].join("\n");
    const checked = await created.backend.open({
      sourceManifestId: manifestId("c"),
      documents: [
        {
          path: "app.tsx",
          source,
          sourceSha256: sourceSha256(source),
          componentTargets: [target("app.tsx", source, "App")],
        },
      ],
    });
    expect(checked.kind).toBe("checked");
    if (checked.kind === "checked") {
      expect(checked.verdict.ok, JSON.stringify(checked.verdict.diagnostics)).toBe(true);
    }
  });

  it("types process.env as read-only optional strings and nothing else of process", async () => {
    // Esm server code reads the project `.env` through `process.env`; client placement
    // refuses `process` in NF admission, after this check.
    const authority = backendAuthority(checker);
    expect(
      new TextDecoder().decode(installedCheckerAuthorityDescriptorV1(authority).bytes),
    ).toContain('"processEnvDeclaration"');
    const created = await createInstalledCheckerVerdictBackendV1(authority);
    if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
    backends.push(created.backend);
    const document = (path: string, lines: readonly string[]) => {
      const source = [...lines, ""].join("\n");
      return { path, source, sourceSha256: sourceSha256(source), componentTargets: [] };
    };
    const checked = await created.backend.open({
      sourceManifestId: manifestId("e"),
      documents: [
        document("exits.ts", ["process.exit(1);", "export {};"]),
        // Not a `globalThis` property: interpreted client code would reach it through `globalThis`.
        document("global.ts", ["export const region = globalThis.process.env.REGION;"]),
        document("narrowed.ts", ["export const value: string = process.env.REQUIRED;"]),
        document("reads.ts", [
          'export const secret: string = process.env.PROVIDER_WEBHOOK_SECRET ?? "";',
          'export const indexed: string | undefined = process.env["SIGNING_KEY"];',
        ]),
        document("written.ts", ['process.env.NAME = "value";', "export {};"]),
      ],
    });
    if (checked.kind !== "checked") throw new Error(JSON.stringify(checked));
    const codes = (path: string) =>
      checked.verdict.diagnostics.filter((row) => row.file === path).map((row) => row.tsCode);
    expect(codes("reads.ts"), JSON.stringify(checked.verdict.diagnostics)).toEqual([]);
    expect(codes("narrowed.ts")).toEqual([2322]);
    expect(codes("written.ts")).toEqual([2542]);
    expect(codes("exits.ts")).toEqual([2339]);
    expect(codes("global.ts")).toEqual([2339]);
  });

  it("types import.meta.env as PUBLIC_ names of optional strings and leaves the rest of import.meta typed", async () => {
    // Any module reads public values as `import.meta.env.PUBLIC_NAME`.
    const authority = backendAuthority(checker);
    expect(
      new TextDecoder().decode(installedCheckerAuthorityDescriptorV1(authority).bytes),
    ).toContain('"importMetaEnvDeclaration"');
    const created = await createInstalledCheckerVerdictBackendV1(authority);
    if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
    backends.push(created.backend);
    const document = (path: string, lines: readonly string[]) => {
      const source = [...lines, ""].join("\n");
      return { path, source, sourceSha256: sourceSha256(source), componentTargets: [] };
    };
    const checked = await created.backend.open({
      sourceManifestId: manifestId("f"),
      documents: [
        document("computed.ts", [
          "declare const x: string;",
          'export const dynamic: string | undefined = import.meta.env["PUBLIC_" + x];',
          "export const plain: string | undefined = import.meta.env[x];",
          "export const probe: number = import.meta.env[x];",
        ]),
        document("narrowed.ts", ["export const value: string = import.meta.env.PUBLIC_X;"]),
        document("reads.ts", [
          "export const docs: string | undefined = import.meta.env.PUBLIC_DOCS_URL;",
          'export const indexed: string | undefined = import.meta.env["PUBLIC_X"];',
          "export const url: string = import.meta.url;",
        ]),
        document("secret.ts", ["export const value = import.meta.env.SECRET;"]),
        document("written.ts", ['import.meta.env.PUBLIC_X = "value";', "export {};"]),
      ],
    });
    if (checked.kind !== "checked") throw new Error(JSON.stringify(checked));
    const codes = (path: string) =>
      checked.verdict.diagnostics.filter((row) => row.file === path).map((row) => row.tsCode);
    expect(codes("reads.ts"), JSON.stringify(checked.verdict.diagnostics)).toEqual([]);
    expect(codes("narrowed.ts")).toEqual([2322]);
    expect(codes("secret.ts")).toEqual([2339]);
    expect(codes("written.ts")).toEqual([2542]);
    // A computed key reads as an implicit `any` (TS7053, dropped), so the `number` probe passes.
    // The checker cannot gate computed reads; the runtime view holds only PUBLIC_ names.
    expect(codes("computed.ts"), JSON.stringify(checked.verdict.diagnostics)).toEqual([]);
  });

  it("infers as tsc --strict does and drops only the implicit-any diagnostics", async () => {
    // An installed package without declarations, as Melty's `howler` ships.
    const authority = backendAuthority(checker);
    const howler = join(authority.installedRoot, "node_modules", "howler");
    mkdirSync(howler, { recursive: true });
    writeFileSync(
      join(howler, "package.json"),
      JSON.stringify({ name: "howler", version: "2.2.4", main: "index.js" }),
    );
    writeFileSync(join(howler, "index.js"), "export class Howl {}\n");
    // Each witness raises the named code under `noImplicitAny` (TypeScript 6.0.3 and tsrs alike).
    const implicitAny: Readonly<Record<string, readonly string[]>> = {
      "7005-7034": ["let xs = [];", "export const read = () => xs;"],
      "7006": ["export function f(p) { return p; }"],
      "7008": ["export class C { x; constructor() {} }"],
      "7010": ["export declare function f();"],
      "7013": ["export interface I { new (); }"],
      "7015": ["declare const a: number[];", "declare const k: string;", "export const v = a[k];"],
      "7016": ['import { Howl } from "howler";', "export const sound: string = new Howl();"],
      "7017": ["export const v = globalThis.nope;"],
      "7019": ["export function f(...rest) { return rest; }"],
      "7020": ["export interface I { (); }"],
      "7022-7024": ["declare function wrap<T>(f: () => T): T;", "export const a = wrap(() => a);"],
      "7023": ["export function f(n: number) { return n > 0 ? f(n - 1) : 0; }"],
      "7031": ["export function f({ a }) { return a; }"],
      "7032": ["export class C { set x(v) {} }"],
      "7033": ["export declare class C { get x(); }"],
      "7039": ['export type M = { [K in "a"] };'],
      "7051": ["export type F = (string) => void;"],
      "7052": ["declare const m: Map<string, number>;", 'export const v = m["k"];'],
      "7053": [
        "declare const o: { a: number };",
        "declare const k: string;",
        "export const v = o[k];",
      ],
      "7057": ["export function* g() { const x = yield 1; return x; }"],
    };
    const refused: Readonly<Record<string, readonly [readonly string[], readonly number[]]>> = {
      // An evolving array is `number[]`, not `any[]`.
      "evolving-wrong": [
        ["const xs = [];", "xs.push(1);", "export const s: string[] = xs;"],
        [2322],
      ],
      "pushed-wrong": [["const xs: number[] = [];", 'xs.push("a");'], [2345]],
      "assigned-wrong": [["export const s: string = 1;"], [2322]],
      // An auto-typed `let` used inconsistently refuses, as under tsc --strict.
      "let-inconsistent": [
        ["let v;", 'if (Math.random() > 0.5) v = "a"; else v = 1;', "export const n = v.length;"],
        [2339],
      ],
      // `new` on a plain function keeps refusing: with the flag off it was TS2350.
      "new-function": [["function f() { return 1; }", "export const v = new f();"], [7009]],
      // A literal key an object literal lacks, and a member typed from its constructor.
      "literal-key": [['export const v = ({ a: 1 })["b"];'], [2339]],
      "constructor-member": [
        ["class C { x; constructor() { this.x = 1; } }", 'new C().x = "s";'],
        [2322],
      ],
    };
    const document = (path: string, lines: readonly string[]) => {
      const source = [...lines, ""].join("\n");
      return { path, source, sourceSha256: sourceSha256(source), componentTargets: [] };
    };
    const documents = [
      document("evolving.ts", ["const xs = [];", "xs.push(1);", "export const ys: number[] = xs;"]),
      // Row 14 of the Melty Karts spike.
      document("row-14.ts", [
        "declare const p: { x: number };",
        "const filteredPositions = [];",
        "filteredPositions.push(p);",
        "export const kept: { x: number }[] = filteredPositions;",
      ]),
      ...Object.entries(implicitAny).map(([code, lines]) =>
        document(`implicit-any/${code}.ts`, lines),
      ),
      ...Object.entries(refused).map(([name, [lines]]) => document(`refused/${name}.ts`, lines)),
    ].sort((left, right) => left.path.localeCompare(right.path));
    const check = async () => {
      const created = await createInstalledCheckerVerdictBackendV1(authority);
      if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
      backends.push(created.backend);
      const checked = await created.backend.open({ sourceManifestId: manifestId("e"), documents });
      if (checked.kind !== "checked") throw new Error(JSON.stringify(checked));
      return checked.verdict.diagnostics;
    };
    const codes = (diagnostics: readonly VerdictDiagnostic[], path: string) =>
      diagnostics.filter((row) => row.file === path).map((row) => row.tsCode);

    // With nothing dropped, each witness raises its named codes and only dropped codes. The set
    // is part of the authority identity, so a changed set is another authority.
    const dropSet = IMPLICIT_ANY_TS_CODES as Set<number>;
    const dropped = [...dropSet];
    const authorityId = installedCheckerAuthorityDescriptorV1(authority).authorityId;
    dropSet.clear();
    let raw: readonly VerdictDiagnostic[];
    try {
      expect(installedCheckerAuthorityDescriptorV1(authority).authorityId).not.toBe(authorityId);
      raw = await check();
    } finally {
      for (const code of dropped) dropSet.add(code);
    }
    expect(installedCheckerAuthorityDescriptorV1(authority).authorityId).toBe(authorityId);
    for (const name of Object.keys(implicitAny)) {
      const rawCodes = codes(raw, `implicit-any/${name}.ts`);
      expect(rawCodes, name).toEqual(expect.arrayContaining(name.split("-").map(Number)));
      expect(
        rawCodes.filter((code) => !dropSet.has(code)),
        name,
      ).toEqual([]);
    }

    const diagnostics = await check();
    const accepted = [
      "evolving.ts",
      "row-14.ts",
      ...Object.keys(implicitAny).map((code) => `implicit-any/${code}.ts`),
    ];
    expect(diagnostics.filter((row) => accepted.includes(row.file ?? ""))).toEqual([]);
    for (const [name, [, expected]] of Object.entries(refused))
      expect(codes(diagnostics, `refused/${name}.ts`), name).toEqual(expected);
  });

  it("types a vendored URL import from its declarations and an untyped one as any", async () => {
    // The vendor lock under the installed root maps each URL; `untyped` has no declarations.
    const authority = backendAuthority(checker);
    const vendor = join(authority.installedRoot, ".karst", "vendor");
    mkdirSync(join(vendor, "mods.test"), { recursive: true });
    writeFileSync(join(vendor, "mods.test", "typed.js"), "export const answer = 42;\n");
    writeFileSync(
      join(vendor, "mods.test", "typed.d.ts"),
      'export type { Shape } from "./shape.js";\nexport declare const answer: number;\n',
    );
    writeFileSync(
      join(vendor, "mods.test", "shape.d.ts"),
      "export interface Shape { readonly value: number }\n",
    );
    writeFileSync(join(vendor, "mods.test", "untyped.js"), "export const anything = 1;\n");
    const hash = `sha384-${"a".repeat(64)}`;
    const row = (path: string, types?: string) => ({
      path,
      integrity: hash,
      file: hash,
      ...(types === undefined ? {} : { types }),
    });
    writeFileSync(
      join(vendor, "lock.json"),
      JSON.stringify({
        lockfileVersion: 1,
        modules: {
          "https://mods.test/typed.js": row("mods.test/typed.js", "mods.test/typed.d.ts"),
          "https://mods.test/typed.d.ts": row("mods.test/typed.d.ts"),
          "https://mods.test/shape": row("mods.test/shape.d.ts"),
          "https://mods.test/untyped.js": row("mods.test/untyped.js"),
        },
      }),
    );
    const created = await createInstalledCheckerVerdictBackendV1(authority);
    if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
    backends.push(created.backend);
    const source = [
      'import { answer, type Shape } from "https://mods.test/typed.js";',
      'import { anything } from "https://mods.test/untyped.js";',
      "export const shape: Shape = { value: answer };",
      "export const loose: string = anything;",
      "export const wrong: string = answer;",
      "",
    ].join("\n");
    const checked = await created.backend.open({
      sourceManifestId: manifestId("d"),
      documents: [
        { path: "app.ts", source, sourceSha256: sourceSha256(source), componentTargets: [] },
      ],
    });
    expect(checked.kind).toBe("checked");
    if (checked.kind !== "checked") return;
    // Only the typed export's misuse is an error: `anything` is `any`.
    expect(checked.verdict.diagnostics).toEqual([
      expect.objectContaining({ tsCode: 2322, file: "app.ts", line: 5 }),
    ]);
  });

  it("types the generated file-route manifest through a constant declaration under file pages", async () => {
    // Without file pages the declaration is absent from the authority.
    expect(
      new TextDecoder().decode(
        installedCheckerAuthorityDescriptorV1(backendAuthority(checker)).bytes,
      ),
    ).not.toContain('"fileRoutesDeclaration"');
    const authority = routerFsBackendAuthority(checker);
    expect(
      new TextDecoder().decode(installedCheckerAuthorityDescriptorV1(authority).bytes),
    ).toContain('"fileRoutesDeclaration"');
    const created = await createInstalledCheckerVerdictBackendV1(authority);
    expect(created.kind, JSON.stringify(created)).toBe("ready");
    if (created.kind !== "ready") return;
    backends.push(created.backend);
    const ROOT = [
      'import { createRouter } from "@solidjs/router";',
      'import { fileRoutes } from "@solidjs/router/fs";',
      'import { pageRoutes } from "virtual:file-routes";',
    ];
    const document = (path: string, lines: readonly string[]) => {
      const source = [...ROOT, ...lines, ""].join("\n");
      return { path, source, sourceSha256: sourceSha256(source), componentTargets: [] };
    };
    const checked = await created.backend.open({
      sourceManifestId: manifestId("d"),
      documents: [
        // `paths` is untyped (the shim types `pageRoutes` without literal paths): any use admits.
        document("link.ts", [
          'import { paths } from "./router";',
          "export const href: string = paths.users(2);",
          "export const untyped: number = paths.anything.at.all();",
          "export const r = createRouter; export const f = fileRoutes; export const p = pageRoutes;",
        ]),
        document("missing.ts", [
          "export const missing = pageRoutes[0]!.nonexistent;",
          "export const r = createRouter; export const f = fileRoutes;",
        ]),
        document("router.ts", [
          "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });",
          "export const { paths } = Router;",
        ]),
        // `pageRoutes` is typed: a wrong use is a diagnostic, not `any`.
        document("wrong.ts", [
          "export const wrong: number = pageRoutes[0]!.path;",
          "export const r = createRouter; export const f = fileRoutes;",
        ]),
      ],
    });
    if (checked.kind !== "checked") throw new Error(JSON.stringify(checked));
    const files = (path: string) => checked.verdict.diagnostics.filter((row) => row.file === path);
    expect(files("router.ts"), JSON.stringify(checked.verdict.diagnostics)).toEqual([]);
    expect(files("link.ts"), JSON.stringify(checked.verdict.diagnostics)).toEqual([]);
    expect(files("wrong.ts").map((row) => row.tsCode)).toContain(2322);
    expect(files("missing.ts").map((row) => row.tsCode)).toContain(2339);
  });

  it("hints an ordinary <a> at a missing Router link component export", async () => {
    const created = await createInstalledCheckerVerdictBackendV1(routerFsBackendAuthority(checker));
    if (created.kind !== "ready") throw new Error(JSON.stringify(created));
    backends.push(created.backend);
    const source = [
      'import { A, Link, NavLink, Missing } from "@solidjs/router";',
      "export const all = [A, Link, NavLink, Missing];",
      "",
    ].join("\n");
    const checked = await created.backend.open({
      sourceManifestId: manifestId("e"),
      documents: [
        { path: "links.ts", source, sourceSha256: sourceSha256(source), componentTargets: [] },
      ],
    });
    if (checked.kind !== "checked") throw new Error(JSON.stringify(checked));
    const rows = checked.verdict.diagnostics;
    const at = (col: number) => rows.find((row) => row.line === 1 && row.col === col);
    for (const [member, col] of [
      ["A", 10],
      ["Link", 13],
      ["NavLink", 19],
    ] as const) {
      const row = at(col);
      expect(row, JSON.stringify(rows)).toMatchObject({
        code: "KST_TYPE_ERROR",
        repair: { id: "resolve-type-error" },
      });
      expect([2305, 2724]).toContain(row?.tsCode);
      expect(row?.message).toMatch(new RegExp(`'${member}'`, "u"));
      expect(row?.message).toContain(
        `this Router has no ${member} component: write <a href="/path">…</a>; the Router handles same-origin links`,
      );
    }
    // Any other missing member keeps the checker's own message.
    expect(at(28)?.message, JSON.stringify(rows)).not.toContain("this Router");
  });

  it("binds installed authority and returns exact component and native JSX verdicts", async () => {
    const installedChecker = await backend(checker);
    const good = [
      'import { catalogVersion } from "karst/catalog";',
      'export function App() { return <div style={{ width: "2px" }}>{catalogVersion}</div>; }',
      "",
    ].join("\n");
    const badResult = "export function Bad() { return () => 1; }\n";
    const opening = await installedChecker.open({
      sourceManifestId: manifestId("1"),
      documents: [
        {
          path: "app.tsx",
          source: good,
          sourceSha256: sourceSha256(good),
          componentTargets: [target("app.tsx", good, "App")],
        },
        {
          path: "bad.ts",
          source: badResult,
          sourceSha256: sourceSha256(badResult),
          componentTargets: [target("bad.ts", badResult, "Bad")],
        },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(opening.verdict.ok).toBe(false);
    expect(opening.verdict.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_TYPE_ERROR",
        fault: "user",
        file: "bad.ts",
        line: 1,
      }),
    );
    const proof = installedCheckerVerdictProofAuthorityV1(opening.candidate);
    expect(proof).toMatchObject({
      sourceManifestId: manifestId("1"),
      authority: {
        checker,
        compilerName: "typescript",
        compilerVersion: {
          strada: INSTALLED_STRADA_COMPILER_VERSION,
          tsrs: INSTALLED_TSRS_COMPILER_VERSION,
        }[checker],
      },
    });
    expect(proof?.queriedPaths).toEqual(["app.tsx", "bad.ts"]);
    expect(proof?.sourceObservations).toEqual([
      { path: "app.tsx", kind: "present", sourceSha256: sourceSha256(good) },
      { path: "bad.ts", kind: "present", sourceSha256: sourceSha256(badResult) },
    ]);
    expect(proof?.targetObservations).toEqual([
      {
        path: "app.tsx",
        componentTargets: [target("app.tsx", good, "App")],
        optimisticTargets: [],
      },
      {
        path: "bad.ts",
        componentTargets: [target("bad.ts", badResult, "Bad")],
        optimisticTargets: [],
      },
    ]);
    expect(opening.work.diagnosticQueriesCompleted).toBe(4);
    // tsrs reports tsgo log counters; Strada reports none.
    if (checker === "tsrs") expect(opening.work.compilerSnapshotClonesReported).toBeGreaterThan(0);
    else expect(opening.work.compilerSnapshotClonesReported).toBe(0);
    expect(opening.work.compilerSourceReadsReported).toBeNull();
  });

  it("attributes intrinsic repairs to authored expressions with the installed checker", async () => {
    const installedChecker = await backend(checker);
    const source = [
      '"use client";',
      'function classes() { return "active"; }',
      "function required(value: string) { return value; }",
      "function Custom(props: { class: string }) { return <div>{props.class}</div>; }",
      "export function App() { return <main>",
      "  <div class={classes} />",
      '  <div class={{ active: "yes" }} />',
      "  <div class={required} />",
      '  <div class={() => "active"} />',
      "  <Custom class={classes} />",
      '  <div class={{ [classes()]: "yes" }} />',
      '  <div class={{ "active": "yes" }} />',
      '  <div class={{ "is-active": "yes" }} />',
      "  <div class={{ 'is-active': 'yes' }} />",
      "</main>; }",
      "",
    ].join("\n");
    // LSP counts CR and CRLF, but not the ECMAScript-only U+2028 separator.
    const crSource = [
      '"use client";',
      'function classes() { return "active"; }',
      "export function App() { return <div class={classes} />; }",
    ].join("\r");
    const separatorSource =
      '"use client";\u2028function classes() { return "active"; }\u2028export function App() { return <div class={classes} />; }';
    const checked = await installedChecker.open({
      sourceManifestId: manifestId("d"),
      documents: [
        {
          path: "app.tsx",
          source,
          sourceSha256: sourceSha256(source),
          componentTargets: [target("app.tsx", source, "App")],
        },
        {
          path: "cr.tsx",
          source: crSource,
          sourceSha256: sourceSha256(crSource),
          componentTargets: [target("cr.tsx", crSource, "App")],
        },
        {
          path: "separator.tsx",
          source: separatorSource,
          sourceSha256: sourceSha256(separatorSource),
          componentTargets: [target("separator.tsx", separatorSource, "App")],
        },
      ],
    });
    expect(checked.kind).toBe("checked");
    if (checked.kind !== "checked") return;
    expect(checked.verdict.ok).toBe(false);
    expect(
      checked.verdict.diagnostics,
      JSON.stringify(checked.verdict.diagnostics, null, 2),
    ).toContainEqual(
      expect.objectContaining({
        file: "app.tsx",
        line: 6,
        col: 14,
        repair: {
          id: "resolve-type-error",
          params: expect.objectContaining({
            attribute: "class",
            action: "invoke",
            expression: "classes",
            replacement: "classes()",
          }),
        },
      }),
    );
    for (const [line, member] of [
      [7, "active"],
      [12, "active"],
      [13, "is-active"],
      [14, "is-active"],
    ] as const) {
      expect(checked.verdict.diagnostics).toContainEqual(
        expect.objectContaining({
          file: "app.tsx",
          line,
          col: 8,
          repair: {
            id: "resolve-type-error",
            params: expect.objectContaining({
              attribute: "class",
              action: "use-boolean-entry",
              member,
              expected: "boolean",
              actual: "string",
            }),
          },
        }),
      );
    }
    for (const line of [8, 9, 10, 11]) {
      const diagnostic = checked.verdict.diagnostics.find(
        (entry) => entry.file === "app.tsx" && entry.line === line,
      );
      expect(diagnostic).toBeDefined();
      expect(diagnostic!.repair.params).not.toHaveProperty("action");
      if (line === 10) expect(diagnostic!.repair.params).not.toHaveProperty("attribute");
    }
    for (const [file, line, col] of [
      ["cr.tsx", 3, 43],
      ["separator.tsx", 1, separatorSource.lastIndexOf("{classes}") + 1],
    ] as const) {
      expect(checked.verdict.diagnostics).toContainEqual(
        expect.objectContaining({
          file,
          line,
          col,
          repair: {
            id: "resolve-type-error",
            params: expect.objectContaining({ action: "invoke", expression: "classes" }),
          },
        }),
      );
    }
  });

  it("retains unaffected verdicts and reconciles refused state before changed, created, and deleted successors", async () => {
    const installedChecker = await backend(checker);
    const app = 'export function App() { return <div style={{ width: "2px" }} />; }\n';
    const stable = "export const stable: number = 1;\n";
    const opening = await installedChecker.open({
      sourceManifestId: manifestId("1"),
      documents: [
        {
          path: "app.tsx",
          source: app,
          sourceSha256: sourceSha256(app),
          componentTargets: [target("app.tsx", app, "App")],
        },
        {
          path: "stable.ts",
          source: stable,
          sourceSha256: sourceSha256(stable),
          componentTargets: [],
        },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(opening.verdict.ok, JSON.stringify(opening.verdict.diagnostics)).toBe(true);
    expect(await installedChecker.settle(opening.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });

    const badApp = "export function App() { return <div style={{ width: 2 }} />; }\n";
    const refused = await installedChecker.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("2"),
      changes: [
        {
          kind: "changed",
          path: "app.tsx",
          source: badApp,
          sourceSha256: sourceSha256(badApp),
          componentTargets: [target("app.tsx", badApp, "App")],
        },
      ],
      invalidation: { kind: "affected", paths: ["app.tsx"] },
    });
    expect(refused.kind).toBe("checked");
    if (refused.kind !== "checked") return;
    expect(refused.verdict.ok).toBe(false);
    expect(refused.verdict.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_TYPE_ERROR",
        file: "app.tsx",
      }),
    );
    expect(refused.candidate.queriedPaths).toEqual(["app.tsx"]);
    expect(refused.work.diagnosticQueriesCompleted).toBe(2);
    expect(installedCheckerVerdictProofAuthorityV1(refused.candidate)).toMatchObject({
      basisSourceManifestId: manifestId("1"),
      invalidationKind: "affected",
      sourceObservations: [
        {
          path: "app.tsx",
          kind: "present",
          sourceSha256: sourceSha256(badApp),
        },
      ],
      targetObservations: [
        {
          path: "app.tsx",
          componentTargets: [target("app.tsx", badApp, "App")],
          optimisticTargets: [],
        },
      ],
    });
    const abandoned = await installedChecker.settle(refused.candidate, "abandoned");
    expect(abandoned).toMatchObject({ kind: "settled", work: { lspRequestsStarted: 0 } });

    // The successor leaves app.tsx alone, so it restores and re-queries it first.
    const created = 'export const created: string = "ok";\n';
    const creation = await installedChecker.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("3"),
      changes: [
        {
          kind: "created",
          path: "created.ts",
          source: created,
          sourceSha256: sourceSha256(created),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: ["app.tsx", "created.ts"] },
    });
    expect(creation.kind).toBe("checked");
    if (creation.kind !== "checked") return;
    expect(creation.verdict.ok, JSON.stringify(creation.verdict.diagnostics)).toBe(true);
    expect(creation.work).toMatchObject({
      documentsCreated: 1,
      diagnosticQueriesCompleted: 5,
      componentWitnessQueriesCompleted: 2,
    });
    if (checker === "tsrs") {
      expect(creation.work.compilerSnapshotClonesReported).toBeGreaterThan(0);
      expect(creation.work.compilerConfigRootReloadsReported).toBeGreaterThan(0);
      expect(creation.work.compilerProjectFilesReported).toBeGreaterThan(0);
    }
    expect(await installedChecker.settle(creation.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });

    const deletion = await installedChecker.prepare({
      basis: creation.candidate,
      sourceManifestId: manifestId("4"),
      changes: [{ kind: "deleted", path: "created.ts" }],
      invalidation: { kind: "affected", paths: [] },
    });
    expect(deletion.kind).toBe("checked");
    if (deletion.kind !== "checked") return;
    expect(deletion.verdict.ok, JSON.stringify(deletion.verdict.diagnostics)).toBe(true);
    expect(deletion.work.documentsDeleted).toBe(1);
    expect(deletion.work.diagnosticQueriesCompleted).toBe(0);
  });

  it("installs a covered new module while retaining exact observations and complete checks", async () => {
    const installedChecker = await backend(checker);
    const app = "export const accepted: number = 1;\n";
    const opening = await installedChecker.open({
      sourceManifestId: manifestId("1"),
      documents: [
        { path: "app.ts", source: app, sourceSha256: sourceSha256(app), componentTargets: [] },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(await installedChecker.settle(opening.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });
    const source = "export const covered: number = 2;\n";
    const exact = (path: string, candidate: string) =>
      path === "covered.ts" && candidate === source;
    const created = await installedChecker.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("2"),
      changes: [
        {
          kind: "created",
          path: "covered.ts",
          source,
          sourceSha256: sourceSha256(source),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: [] },
      coveredNewModule: exact,
    });
    expect(created.kind).toBe("checked");
    if (created.kind !== "checked") return;
    expect(created.verdict.ok).toBe(true);
    expect(created.work).toMatchObject({
      documentsCreated: 1,
      sourceHashesCompleted: 1,
      diagnosticQueriesCompleted: 0,
    });
    expect(created.candidate.queriedPaths).toEqual([]);
    expect(installedCheckerVerdictProofAuthorityV1(created.candidate)?.sourceObservations).toEqual([
      { path: "covered.ts", kind: "present", sourceSha256: sourceSha256(source) },
    ]);
    expect(await installedChecker.settle(created.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });
    const complete = await installedChecker.prepare({
      basis: created.candidate,
      sourceManifestId: manifestId("3"),
      changes: [],
      invalidation: { kind: "complete" },
      coveredNewModule: () => true,
    });
    expect(complete.kind).toBe("checked");
    if (complete.kind === "checked")
      expect(complete.candidate.queriedPaths).toEqual(["app.ts", "covered.ts"]);
  });

  it("closes uncertain compiler state on cancellation and returns coded system work", async () => {
    const installedChecker = await backend(checker);
    const source = "export const value: number = 1;\n";
    const opening = await installedChecker.open({
      sourceManifestId: manifestId("1"),
      documents: [
        { path: "app.ts", source, sourceSha256: sourceSha256(source), componentTargets: [] },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(await installedChecker.settle(opening.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });
    const controller = new AbortController();
    controller.abort();
    const held = await installedChecker.prepare(
      {
        basis: opening.candidate,
        sourceManifestId: manifestId("2"),
        changes: [
          {
            kind: "changed",
            path: "app.ts",
            source: "export const value: number = 2;\n",
            sourceSha256: sourceSha256("export const value: number = 2;\n"),
            componentTargets: [],
          },
        ],
        invalidation: { kind: "affected", paths: ["app.ts"] },
      },
      controller.signal,
    );
    expect(held).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", fault: "system" }],
    });
    expect(held.work.documentsChanged).toBe(1);
    expect(held.work.lspRequestsStarted).toBe(1);
    expect(held.work.lspRequestsCompleted).toBe(0);
    expect(installedChecker.closed).toBe(true);
  });

  it("abandons a preflight-refused created document without disturbing accepted compiler state", async () => {
    const installedChecker = await backend(checker);
    const app = "export const accepted: number = 1;\n";
    const opening = await installedChecker.open({
      sourceManifestId: manifestId("a"),
      documents: [
        {
          path: "app.ts",
          source: app,
          sourceSha256: sourceSha256(app),
          componentTargets: [],
        },
      ],
    });
    expect(opening.kind).toBe("checked");
    if (opening.kind !== "checked") return;
    expect(await installedChecker.settle(opening.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });

    const escaped = '/// <reference types="../../outside" />\nexport const created = 1;\n';
    const refused = await installedChecker.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("b"),
      changes: [
        {
          kind: "created",
          path: "created.ts",
          source: escaped,
          sourceSha256: sourceSha256(escaped),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: ["created.ts"] },
    });
    expect(refused.kind).toBe("checked");
    if (refused.kind !== "checked") return;
    expect(refused.verdict).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_TYPE_ERROR", fault: "user" }],
    });
    expect(refused.work.documentsCreated).toBe(0);
    const abandoned = await installedChecker.settle(refused.candidate, "abandoned");
    expect(abandoned).toMatchObject({ kind: "settled", work: { documentsDeleted: 0 } });
    expect(installedChecker.closed).toBe(false);

    const corrected = "export const created: number = 2;\n";
    const retry = await installedChecker.prepare({
      basis: opening.candidate,
      sourceManifestId: manifestId("c"),
      changes: [
        {
          kind: "created",
          path: "created.ts",
          source: corrected,
          sourceSha256: sourceSha256(corrected),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: ["created.ts"] },
    });
    expect(retry.kind).toBe("checked");
    if (retry.kind === "checked") {
      expect(retry.verdict.ok, JSON.stringify(retry.verdict.diagnostics)).toBe(true);
      // Nothing was left to restore: only its own query.
      expect(retry.work).toMatchObject({ documentsCreated: 1, diagnosticQueriesStarted: 1 });
    }
  });

  it("adopts a roster without checking it, and its successor checks its own change", async () => {
    const installedChecker = await backend(checker);
    // A type error the adoption does not see: the verdict is trusted, not recomputed.
    const app = 'export const accepted: number = "one";\nexport const other = 1;\n';
    const adopted = await installedChecker.adopt({
      sourceManifestId: manifestId("a"),
      documents: [
        { path: "app.ts", source: app, sourceSha256: sourceSha256(app), componentTargets: [] },
      ],
    });
    expect(adopted.kind).toBe("checked");
    if (adopted.kind !== "checked") return;
    expect(adopted.candidate).toMatchObject({
      verdict: "adopted",
      ok: true,
      queriedPaths: ["app.ts"],
    });
    expect(adopted.verdict).toMatchObject({ ok: true, diagnostics: [] });
    expect(adopted.work).toMatchObject({ diagnosticQueriesStarted: 0, documentsCreated: 1 });
    expect(await installedChecker.settle(adopted.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });

    const used = 'import { other } from "./app";\nexport const sum: string = other;\n';
    const successor = await installedChecker.prepare({
      basis: adopted.candidate,
      sourceManifestId: manifestId("b"),
      changes: [
        {
          kind: "created",
          path: "use.ts",
          source: used,
          sourceSha256: sourceSha256(used),
          componentTargets: [],
        },
      ],
      invalidation: { kind: "affected", paths: ["use.ts"] },
    });
    expect(successor.kind).toBe("checked");
    if (successor.kind !== "checked") return;
    expect(successor.candidate.verdict).toBe("checked");
    expect(successor.verdict.diagnostics).toEqual([
      expect.objectContaining({ code: "KST_TYPE_ERROR", file: "use.ts" }),
    ]);
  });

  it("holds an adoption whose document no longer passes preflight", async () => {
    const installedChecker = await backend(checker);
    const escaped = '/// <reference types="../../outside" />\nexport const created = 1;\n';
    const held = await installedChecker.adopt({
      sourceManifestId: manifestId("a"),
      documents: [
        {
          path: "app.ts",
          source: escaped,
          sourceSha256: sourceSha256(escaped),
          componentTargets: [],
        },
      ],
    });
    expect(held).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", fault: "system" }],
    });
    expect(installedChecker.closed).toBe(true);
  });
});

// Refusals and startup checks decided by the backend before any compiler output: one checker.
describe("retained installed LSP verdict backend, checker-independent", () => {
  const checker = "tsrs" as const;

  it.each(["changed-existing", "wrong-source", "preflight"] as const)(
    "refuses omitted diagnostics for %s despite a host callback",
    async (scenario) => {
      const installedChecker = await backend(checker);
      const app = "export const accepted: number = 1;\n";
      const opening = await installedChecker.open({
        sourceManifestId: manifestId("1"),
        documents: [
          { path: "app.ts", source: app, sourceSha256: sourceSha256(app), componentTargets: [] },
        ],
      });
      expect(opening.kind).toBe("checked");
      if (opening.kind !== "checked") return;
      expect(await installedChecker.settle(opening.candidate, "accepted")).toMatchObject({
        kind: "settled",
      });
      const source =
        scenario === "preflight"
          ? '/// <reference types="../../outside" />\nexport const value = 1;\n'
          : 'export const value: number = "bad";\n';
      const result = await installedChecker.prepare({
        basis: opening.candidate,
        sourceManifestId: manifestId("2"),
        changes: [
          {
            kind: scenario === "changed-existing" ? "changed" : "created",
            path: scenario === "changed-existing" ? "app.ts" : "created.ts",
            source,
            sourceSha256: sourceSha256(source),
            componentTargets: [],
          },
        ],
        invalidation: { kind: "affected", paths: [] },
        coveredNewModule: (_path, candidate) => scenario !== "wrong-source" || candidate === app,
      });
      expect(result).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_TYPE_CHECKER_FAILED",
            fault: "system",
            message: expect.stringContaining("affected diagnostics omit a changed source path"),
          },
        ],
      });
      if (scenario === "preflight")
        expect(result.work).toMatchObject({ sourcePreflightRefusals: 1, documentsCreated: 0 });
    },
  );

  it.each(["../../outside", "/tmp/karst-outside-types"])(
    "refuses authored type-reference directory %s before LSP installation",
    async (specifier) => {
      const installedChecker = await backend(checker);
      const source = `/// <reference types=${JSON.stringify(specifier)} />\nexport const value = 1;\n`;
      const attempt = await installedChecker.open({
        sourceManifestId: manifestId("e"),
        documents: [
          {
            path: "app.ts",
            source,
            sourceSha256: sourceSha256(source),
            componentTargets: [],
          },
        ],
      });
      expect(attempt.kind).toBe("checked");
      if (attempt.kind !== "checked") return;
      expect(attempt.verdict).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_TYPE_ERROR",
            fault: "user",
            message: expect.stringContaining(specifier),
            repair: { id: "resolve-type-error" },
          },
        ],
      });
      expect(attempt.work).toMatchObject({
        typeReferenceDirectivesRead: 1,
        sourcePreflightRefusals: 1,
        documentsCreated: 0,
        documentBytesWritten: 0,
        diagnosticQueriesStarted: 0,
        diagnosticVerdictItemsRetained: 1,
      });
      const settled = await installedChecker.settle(attempt.candidate, "abandoned");
      expect(settled.kind).toBe("settled");
      expect(installedChecker.closed).toBe(true);
    },
  );

  it("refuses a false source identity with partial hash work and no compiler proof", async () => {
    const installedChecker = await backend(checker);
    const source = "export const value = 1;\n";
    const held = await installedChecker.open({
      sourceManifestId: manifestId("f"),
      documents: [
        {
          path: "app.ts",
          source,
          sourceSha256: `sha256:${"0".repeat(64)}`,
          componentTargets: [],
        },
      ],
    });
    expect(held).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", fault: "system" }],
      work: {
        sourceHashesStarted: 1,
        sourceHashesCompleted: 0,
        sourceBytesHashed: Buffer.byteLength(source),
        typeReferenceParsesStarted: 0,
      },
    });
    expect(installedChecker.closed).toBe(true);
  });

  it("returns partial startup work when installed compiler authority is false", async () => {
    // The type admits only the pinned compiler version; this case forges another one.
    const result = await createInstalledCheckerVerdictBackendV1({
      ...backendAuthority(checker),
      compilerVersion: "0.0.0",
    } as unknown as InstalledCheckerAuthorityV1);
    expect(result).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", fault: "system" }],
      work: {
        configurationFilesStarted: 0,
        processesStarted: 0,
        initializeRequestsStarted: 0,
      },
    });
  });
});

describe("installed tsrs LSP verdict backend", () => {
  /** The tsrs package directory copied, optionally without one library file. */
  function tsrsCopy(missing?: string): string {
    const directory = mkdtempSync(join(tmpdir(), "karst-tsrs-compiler-"));
    roots.push(directory);
    cpSync(dirname(TSRS_EXECUTABLE), directory, {
      recursive: true,
      filter: (source) => missing === undefined || !source.endsWith(`/${missing}`),
    });
    return join(directory, "tsrs");
  }

  /** A launcher that rewrites the generated tsconfig before the configuration check runs. */
  function configurationRewriter(
    edit: (options: Record<string, unknown>) => void,
  ): ProcessLauncher {
    return Object.freeze({
      launch(input: LaunchInput) {
        if (input.args[0] === "-p" && input.cwd !== undefined) {
          const file = join(input.cwd, "tsconfig.json");
          const config = JSON.parse(readFileSync(file, "utf8")) as {
            compilerOptions: Record<string, unknown>;
          };
          edit(config.compilerOptions);
          writeFileSync(file, JSON.stringify(config));
        }
        return nodeProcessLauncher.launch(input);
      },
      signal(processId: number, signal: NodeJS.Signals) {
        return nodeProcessLauncher.signal(processId, signal);
      },
    });
  }

  it("runs the configuration check once per configuration, and always with an injected launcher", async () => {
    const authority = backendAuthority("tsrs");
    const started = async (from = authority, launcher?: ProcessLauncher) => {
      const created = await createInstalledCheckerVerdictBackendV1(from, undefined, launcher);
      if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
      backends.push(created.backend);
      return created.work.processesStarted;
    };
    expect(await started()).toBe(2);
    expect(await started()).toBe(1);
    expect(await started(authority, nodeProcessLauncher)).toBe(2);
    // Another installed tree is another configuration.
    expect(await started(backendAuthority("tsrs"))).toBe(2);
  });

  it.each([
    // Named by the tsconfig `lib` option.
    [
      "lib.dom.iterable.d.ts",
      /program-wide TypeScript errors: .*lib\.dom\.iterable\.d\.ts named by the lib option/u,
    ],
    // Reached only through `/// <reference lib>` in another lib.
    [
      "lib.es2021.d.ts",
      /program-wide TypeScript errors: .*lib\.es2021\.d\.ts referenced by .*lib\.es2022\.d\.ts/u,
    ],
  ])("holds instead of a clean verdict when %s is missing", async (missing, message) => {
    const created = await createInstalledCheckerVerdictBackendV1({
      ...backendAuthority("tsrs"),
      executableFile: tsrsCopy(missing),
    });
    expect(created).toMatchObject({
      kind: "held",
      diagnostics: [
        {
          code: "KST_TYPE_CHECKER_FAILED",
          fault: "system",
          message: expect.stringMatching(message),
        },
      ],
      work: { processesStarted: 0 },
    });
  });

  it.each([
    [
      "a bad lib entry",
      (options: Record<string, unknown>) => {
        options.lib = [...(options.lib as string[]), "Nonexistent"];
      },
      /program-wide TypeScript errors: .*TS6046/u,
    ],
    [
      "an unknown option",
      (options: Record<string, unknown>) => {
        options.bogusOption = true;
      },
      /program-wide TypeScript errors: .*TS5023: Unknown compiler option 'bogusOption'/u,
    ],
  ])("holds instead of a clean verdict on %s", async (_name, edit, message) => {
    const created = await createInstalledCheckerVerdictBackendV1(
      backendAuthority("tsrs"),
      undefined,
      configurationRewriter(edit),
    );
    expect(created).toMatchObject({
      kind: "held",
      diagnostics: [
        {
          code: "KST_TYPE_CHECKER_FAILED",
          fault: "system",
          message: expect.stringMatching(message),
        },
      ],
      work: { processesStarted: 1, initializeRequestsStarted: 0 },
    });
  });
});

describe("installed Strada LSP verdict backend", () => {
  it.each([
    // Named by the tsconfig `lib` option: TypeScript reports it as an options diagnostic.
    [
      "lib.dom.iterable.d.ts",
      /program-wide TypeScript errors: TS6053: .*lib\.dom\.iterable\.d\.ts/u,
    ],
    // Reached only through `/// <reference lib>` in another lib, whose diagnostics skipLibCheck hides.
    [
      "lib.es2021.d.ts",
      /program-wide TypeScript errors: .*lib\.es2021\.d\.ts referenced by .*lib\.es2022\.d\.ts is not in the program/u,
    ],
  ])("holds instead of a clean verdict when %s is missing", async (missing, message) => {
    // The compiler directory is a copy of the real one without the missing library file.
    const compiler = mkdtempSync(join(tmpdir(), "karst-strada-compiler-"));
    roots.push(compiler);
    cpSync(STRADA_PACKAGE_JSON, join(compiler, "package.json"));
    cpSync(join(dirname(STRADA_PACKAGE_JSON), "lib"), join(compiler, "lib"), {
      recursive: true,
      filter: (source) => !source.endsWith(`/${missing}`),
    });
    const created = await createInstalledCheckerVerdictBackendV1(
      backendAuthority("strada", false, compiler),
    );
    if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
    backends.push(created.backend);
    const source = "export const value: number = 1;\n";
    const attempt = await created.backend.open({
      sourceManifestId: manifestId("1"),
      documents: [
        { path: "app.ts", source, sourceSha256: sourceSha256(source), componentTargets: [] },
      ],
    });
    expect(attempt).toMatchObject({
      kind: "held",
      diagnostics: [
        {
          code: "KST_TYPE_CHECKER_FAILED",
          fault: "system",
          message: expect.stringMatching(message),
        },
      ],
    });
    expect(created.backend.closed).toBe(true);
  });
});
