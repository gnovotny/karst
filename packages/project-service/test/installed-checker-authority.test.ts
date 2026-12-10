import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  createInstalledCheckerVerdictBackendV1,
  INSTALLED_TSRS_COMPILER_VERSION,
  INSTALLED_TSRS_VERSION,
  installedCheckerAuthorityDescriptorV1,
  installedCheckerProjectDialectV1,
  type InstalledTypeCheckerV1,
} from "@karst/ts-checker";
import { emitProjectDialectDts } from "@karst/nf-transform";
import { admitCompleteCanonicalProjectSource } from "@karst/atlas";
import type { LaunchInput, ProcessLauncher } from "@karst/os";
import { nodeProcessLauncher } from "@karst/os/node";
import {
  derivationAuthorityComponentV1,
  derivationAuthorityV1,
  projectInstalledCheckerAuthorityComponentV1,
  resolvedDerivationContextV1,
  SolidCatalogSurface,
  type DerivationAuthorityKindV1,
  type ResolvedDerivationContextV1,
} from "@karst/authoring/project-session";
import { hashCanonicalFieldTupleSync } from "@karst/crypto";
import { afterAll, afterEach, describe, expect, test } from "vitest";

import {
  InstalledCheckerAuthorityError,
  installedTypeCheckerAuthority,
} from "../src/installed-checker-authority.js";
import { installedPackageTypesV1 } from "../src/installed-solid-authority.js";
import { SourceTypeProjectV1 } from "@karst/authoring/source-type-lookup";
import { projectBaseDerivationContextV1 } from "../src/session-authorities.js";
import { createInstalledCheckerSelectionOwnerV1 } from "../src/installed-checker-selection.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectInstalledCheckerVerdictProviderV1 } from "../../authoring/src/project-installed-checker-verdict.js";
import { createFsCandidateTypingsPublisher } from "../../authoring/src/project-collection-typings.js";
import { generateProjectCollectionTypings } from "../../authoring/src/project-collection-typings.js";
import { normalizedSourceFileForDerivedV1 } from "../../authoring/src/project-derive.js";
import { deriveColdProjectFacts } from "../../authoring/src/project-revision-preparer.js";
import { ecosystemGraphIdentity, type ProjectDependencies } from "../src/project-dependencies.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_TSRS_PLATFORM_PACKAGE,
  testProjectDependencies,
} from "./project-dependencies-fixture.js";

const roots: string[] = [];
const SERVING_PROJECTION = createProjectCatalogServing().servingProjection;
const PROJECT_DIALECT = installedCheckerProjectDialectV1(emitProjectDialectDts(SERVING_PROJECTION));

type InstalledCheckerFixture = Readonly<{
  root: string;
  dependencies: ProjectDependencies;
}>;

async function fixture(owned = true): Promise<InstalledCheckerFixture> {
  const root = await mkdtemp(join(tmpdir(), "karst-installed-checker-authority-"));
  if (owned) roots.push(root);
  await installTestReleasePackages(root);
  return Object.freeze({ root, dependencies: await installTestDependencies(root) });
}

const acquire = (found: InstalledCheckerFixture, checker: InstalledTypeCheckerV1 = "tsrs") =>
  installedTypeCheckerAuthority(found.dependencies, false, PROJECT_DIALECT, checker);

/** A launcher that records each launch and runs it with the default Node launcher. */
function recordingLauncher(launches: LaunchInput[]): ProcessLauncher {
  return Object.freeze({
    launch(input: LaunchInput) {
      launches.push(input);
      return nodeProcessLauncher.launch(input);
    },
    signal(processId: number, signal: NodeJS.Signals) {
      return nodeProcessLauncher.signal(processId, signal);
    },
  });
}

// One acquisition shared by cases that neither mutate its root nor need a fresh epoch.
let shared: Promise<InstalledCheckerFixture> | undefined;
const sharedFixture = (): Promise<InstalledCheckerFixture> => (shared ??= fixture(false));

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

afterAll(async () => {
  if (shared !== undefined) await rm((await shared).root, { recursive: true, force: true });
});

describe("installed checker session authority", () => {
  const authority = <K extends DerivationAuthorityKindV1>(kind: K, name: string) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        derivationAuthorityComponentV1({
          revision: 1,
          name,
          version: "1",
          bytes: new TextEncoder().encode(name),
        }),
      ],
    });

  function baseContext(checkerId: `b3:${string}`): ResolvedDerivationContextV1 {
    return resolvedDerivationContextV1({
      revision: 1,
      parserCompiler: derivationAuthorityV1({
        revision: 1,
        kind: "parser-compiler",
        components: [
          derivationAuthorityComponentV1({
            revision: 1,
            name: "test-parser",
            version: "1",
            bytes: new TextEncoder().encode("test-parser"),
          }),
          projectInstalledCheckerAuthorityComponentV1(checkerId),
        ],
      }),
      catalogContracts: authority("catalog-contracts", "test-catalog"),
      importResolution: authority("import-resolution", "test-import-resolution"),
      correspondenceImpact: authority("correspondence-impact", "test-correspondence"),
      claimExtraction: authority("claim-extraction", "test-claims"),
      authorityInputDerivation: authority("authority-input-derivation", "test-authority-input"),
      preparationAlgorithm: authority("preparation-algorithm", "test-preparation"),
    });
  }

  test("acquires the native checker by package lookup under the installed tree, keyed by dependency identity", async () => {
    const found = await sharedFixture();
    const acquired = acquire(found);
    const authority = acquired.authority;
    if (authority.checker !== "tsrs") throw new Error("expected the tsrs authority");
    expect(authority).toMatchObject({
      compilerName: "typescript",
      tsrsVersion: INSTALLED_TSRS_VERSION,
      compilerVersion: INSTALLED_TSRS_COMPILER_VERSION,
      protocol: "lsp-stdio-v1",
      installedRoot: found.root,
      dependencyIdentity: found.dependencies.identity,
      compilerIdentity: found.dependencies.identity,
      fileRoutes: false,
    });
    expect(authority.executableFile).toBe(
      await realpath(join(found.root, "node_modules", TEST_TSRS_PLATFORM_PACKAGE, "tsrs")),
    );
    const descriptor = installedCheckerAuthorityDescriptorV1(authority);
    expect(acquired.authorityId).toBe(descriptor.authorityId);
    // Both authority ids are canonical BLAKE3 ids under their own domain.
    expect(descriptor.authorityId).toBe(
      hashCanonicalFieldTupleSync("installed-checker-authority-v4", [
        new TextDecoder().decode(descriptor.bytes),
      ]),
    );
    expect(acquired.parserCompilerAuthorityId).toMatch(/^b3:[0-9a-f]{32}$/u);
    expect(acquired.parserCompilerAuthorityId).not.toBe(acquired.authorityId);
    expect(new TextDecoder().decode(descriptor.bytes)).toContain(
      `"tsrsVersion":"${INSTALLED_TSRS_VERSION}"`,
    );
    // Package manifests are read; nothing installed is hashed.
    expect(acquired.work).toMatchObject({ hashesStarted: 0, installedFileEntriesVisited: 0 });
    expect(acquired.work.fileReadsCompleted).toBeGreaterThan(0);
    expect(acquire(found)).toBe(acquired);
    // The dependency identity names the installed files: a fresh read of the same files reuses it.
    expect(
      installedTypeCheckerAuthority(
        await testProjectDependencies(found.root),
        false,
        PROJECT_DIALECT,
        "tsrs",
      ),
    ).toBe(acquired);
    const other = installedTypeCheckerAuthority(
      { ...found.dependencies, identity: `b3:${"0".repeat(52)}` },
      false,
      PROJECT_DIALECT,
      "tsrs",
    );
    expect(other.authorityId).not.toBe(acquired.authorityId);
    expect(other.parserCompilerAuthorityId).not.toBe(acquired.parserCompilerAuthorityId);
  }, 60_000);

  test("creates one lazy backend owner and permits replacement only after close", async () => {
    const found = await fixture();
    const launches: LaunchInput[] = [];
    const owner = createInstalledCheckerSelectionOwnerV1(found.dependencies, SERVING_PROJECTION, {
      checker: "tsrs",
      launcher: recordingLauncher(launches),
    });
    try {
      const { factory } = owner.select(baseContext(acquire(found).authorityId));
      const first = await factory.create();
      expect(first.kind).toBe("ready");
      if (first.kind !== "ready") throw new Error("installed checker backend did not start");
      expect(first.backend.authorityId).toBe(factory.authorityId);
      // The one program-wide configuration check, then the LSP server.
      expect(launches.map((launch) => launch.args[0])).toEqual(["-p", "--lsp"]);
      expect(launches[1]?.args).toEqual(["--lsp", "--stdio"]);
      await expect(factory.create()).rejects.toThrow("already has an active owner");
      await first.backend.close();
      const replacement = await factory.create();
      expect(replacement.kind).toBe("ready");
      if (replacement.kind !== "ready")
        throw new Error("replacement checker backend did not start");
      expect(launches).toHaveLength(4);
      await replacement.backend.close();
      const closingCreation = factory.create();
      await Promise.resolve();
      const closing = owner.close();
      const closingAttempt = await closingCreation;
      expect(closingAttempt.kind).toBe("ready");
      await closing;
      if (closingAttempt.kind === "ready") expect(closingAttempt.backend.closed).toBe(true);
      await expect(factory.create()).rejects.toThrow("installed checker selection owner is closed");
    } finally {
      await owner.close();
    }
  }, 60_000);

  test("publishes only an authenticated accepted collection declaration and retains it after refusal", async () => {
    const found = await fixture();
    const acquired = acquire(found);
    const diskPublisher = createFsCandidateTypingsPublisher({
      outputPath: join(found.root, "karst-env.d.ts"),
    });
    let failPublication = true;
    const factory = Object.freeze({
      authorityId: acquired.authorityId,
      acquisitionWork: acquired.work,
      servingProjection: SERVING_PROJECTION,
      candidateTypingsPublisher: Object.freeze({
        outputPath: diskPublisher.outputPath,
        async publish(...args: Parameters<typeof diskPublisher.publish>) {
          if (failPublication) {
            failPublication = false;
            throw new Error("synthetic accepted declaration write failure");
          }
          return diskPublisher.publish(...args);
        },
      }),
      create: () => createInstalledCheckerVerdictBackendV1(acquired.authority),
    });
    const context = baseContext(factory.authorityId);
    const source = (value: string) =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: Object.freeze([
          Object.freeze({
            path: "src/app.ts",
            kind: "module" as const,
            bytes: new TextEncoder().encode(`export const value: number = ${value};\n`),
          }),
        ]),
      });
    const factsFor = async (
      value: string,
      predecessorFacts?: Awaited<ReturnType<typeof deriveColdProjectFacts>>["facts"],
    ) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(value),
            assets: { revision: 1, assets: [] },
            derivationContext: context,
            ...(predecessorFacts === undefined
              ? {}
              : { predecessorFacts, changedSourcePaths: ["src/app.ts"] }),
          },
          new AbortController().signal,
        )
      ).facts;
    const provider = createProjectInstalledCheckerVerdictProviderV1(factory);
    try {
      const initialFacts = await factsFor("1");
      const opening = await provider.opening(initialFacts, [], new AbortController().signal);
      expect(opening.kind).toBe("checked");
      if (opening.kind !== "checked") return;
      const output = join(found.root, "karst-env.d.ts");
      await expect(readFile(output, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      expect(await provider.settle(opening.candidate, "accepted")).toMatchObject({
        kind: "held",
        diagnostics: [
          expect.objectContaining({ code: "KST_TYPE_CHECKER_FAILED", fault: "system" }),
        ],
      });
      expect(provider.retainsAccepted(opening.candidate)).toBe(false);
      await expect(readFile(output, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

      const recovered = await provider.opening(initialFacts, [], new AbortController().signal);
      expect(recovered.kind).toBe("checked");
      if (recovered.kind !== "checked") return;
      expect(await provider.settle(recovered.candidate, "accepted")).toMatchObject({
        kind: "settled",
      });
      const acceptedDeclaration = await readFile(output, "utf8");
      expect(acceptedDeclaration).toContain("karst-freshness: fresh");
      expect(acceptedDeclaration).toContain("interface KarstCollectionRegistry");

      const abandonedFacts = await factsFor("2", initialFacts);
      const uncommitted = await provider.successor(
        initialFacts,
        abandonedFacts,
        [],
        new AbortController().signal,
      );
      expect(uncommitted.kind).toBe("checked");
      expect(await readFile(output, "utf8")).toBe(acceptedDeclaration);
      if (uncommitted.kind !== "checked") return;
      expect(await provider.settle(uncommitted.candidate, "abandoned")).toMatchObject({
        kind: "settled",
      });
      expect(await readFile(output, "utf8")).toBe(acceptedDeclaration);

      const refusedFacts = await factsFor('"wrong"', initialFacts);
      const refused = await provider.successor(
        initialFacts,
        refusedFacts,
        [],
        new AbortController().signal,
      );
      expect(refused.kind).toBe("refused");
      expect(await readFile(output, "utf8")).toBe(acceptedDeclaration);
      expect(provider.retainsAccepted(recovered.candidate)).toBe(true);
    } finally {
      await provider.reset();
    }
  }, 60_000);

  test("checks a same-edit collection and consumer against candidate types before publishing accepted declarations", async () => {
    const found = await fixture();
    const acquired = acquire(found);
    const factory = Object.freeze({
      authorityId: acquired.authorityId,
      acquisitionWork: acquired.work,
      servingProjection: SERVING_PROJECTION,
      candidateTypingsPublisher: createFsCandidateTypingsPublisher({
        outputPath: join(found.root, "karst-env.d.ts"),
      }),
      create: () => createInstalledCheckerVerdictBackendV1(acquired.authority),
    });
    const context = baseContext(factory.authorityId);
    const schema = `import { collection } from "karst/db";
export const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  state: { type: "enum", values: ["open", "done"], default: "open", required: true },
});
`;
    const consumer = (predicate: string, selectedField: string) => `"use server";
import { find, create } from "karst/db";
export async function rows() {
  const result = await find({ collection: "tasks", where: { state: { equals: ${predicate} } },
    select: { ${selectedField}: true } });
  const title: string | null | undefined = result[0]?.${selectedField};
  await create({ collection: "tasks", data: { title: "new", state: "open" } });
  return title;
}
`;
    const source = (schemaSource?: string, consumerSource?: string) =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: Object.freeze([
          ...(consumerSource === undefined
            ? []
            : [
                Object.freeze({
                  path: "src/consumer.ts",
                  kind: "module" as const,
                  bytes: new TextEncoder().encode(consumerSource),
                }),
              ]),
          ...(schemaSource === undefined
            ? []
            : [
                Object.freeze({
                  path: "src/schema.ts",
                  kind: "module" as const,
                  bytes: new TextEncoder().encode(schemaSource),
                }),
              ]),
          Object.freeze({
            path: "src/seed.ts",
            kind: "module" as const,
            bytes: new TextEncoder().encode("export const seed = 1;\n"),
          }),
        ]),
      });
    const factsFor = async (
      schemaSource?: string,
      consumerSource?: string,
      predecessorFacts?: Awaited<ReturnType<typeof deriveColdProjectFacts>>["facts"],
    ) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(schemaSource, consumerSource),
            assets: { revision: 1, assets: [] },
            derivationContext: context,
            ...(predecessorFacts === undefined
              ? {}
              : {
                  predecessorFacts,
                  changedSourcePaths: ["src/consumer.ts", "src/schema.ts"],
                }),
          },
          new AbortController().signal,
        )
      ).facts;
    const provider = createProjectInstalledCheckerVerdictProviderV1(factory);
    const output = join(found.root, "karst-env.d.ts");
    try {
      const baselineFacts = await factsFor();
      const baseline = await provider.opening(baselineFacts, [], new AbortController().signal);
      expect(baseline.kind).toBe("checked");
      if (baseline.kind !== "checked") return;
      expect(await provider.settle(baseline.candidate, "accepted")).toMatchObject({
        kind: "settled",
      });
      const baselineDeclaration = await readFile(output, "utf8");
      expect(baselineDeclaration).not.toContain('readonly "tasks":');

      const validConsumer = consumer('"open"', "title");
      const candidateFacts = await factsFor(schema, validConsumer, baselineFacts);
      const expected = generateProjectCollectionTypings(
        {
          files: candidateFacts.derived.files.map(normalizedSourceFileForDerivedV1),
        },
        SERVING_PROJECTION,
      ).declarations;
      const candidate = await provider.successor(
        baselineFacts,
        candidateFacts,
        [],
        new AbortController().signal,
      );
      expect(candidate.kind).toBe("checked");
      if (candidate.kind !== "checked") return;
      expect(candidate.candidate.collectionDeclarationSha256).toBe(
        `sha256:${createHash("sha256").update(expected).digest("hex")}`,
      );
      expect(expected).toContain('readonly "tasks":');
      expect(await readFile(output, "utf8")).toBe(baselineDeclaration);
      expect(await provider.settle(candidate.candidate, "accepted")).toMatchObject({
        kind: "settled",
      });
      const acceptedDeclaration = await readFile(output, "utf8");
      expect(acceptedDeclaration).toContain(expected);
      expect(acceptedDeclaration).toContain("karst-freshness: fresh");

      for (const invalidConsumer of [
        consumer('"archived"', "title"),
        consumer('"open"', "missingField"),
      ]) {
        const invalidFacts = await factsFor(schema, invalidConsumer, candidateFacts);
        const invalid = await provider.successor(
          candidateFacts,
          invalidFacts,
          [],
          new AbortController().signal,
        );
        expect(invalid.kind).toBe("refused");
        if (invalid.kind === "refused") expect(invalid.diagnostics.length).toBeGreaterThan(0);
        expect(await readFile(output, "utf8")).toBe(acceptedDeclaration);
      }
      const cancelled = new AbortController();
      cancelled.abort();
      const held = await provider.successor(candidateFacts, candidateFacts, [], cancelled.signal);
      expect(held.kind).toBe("held");
      expect(await readFile(output, "utf8")).toBe(acceptedDeclaration);
    } finally {
      await provider.reset();
    }
  }, 240_000);

  test("re-checks only the modules that read a changed collection's typings, with the complete check's verdict", async () => {
    const found = await fixture();
    const acquired = acquire(found);
    // The affected paths of each `prepare`, refused attempts included.
    const invalidations: unknown[] = [];
    const factory = Object.freeze({
      authorityId: acquired.authorityId,
      acquisitionWork: acquired.work,
      servingProjection: SERVING_PROJECTION,
      async create() {
        const created = await createInstalledCheckerVerdictBackendV1(acquired.authority);
        if (created.kind !== "ready") return created;
        const backend = created.backend;
        return Object.freeze({
          ...created,
          backend: Object.freeze({
            authorityId: backend.authorityId,
            open: (...args: Parameters<typeof backend.open>) => backend.open(...args),
            adopt: (...args: Parameters<typeof backend.adopt>) => backend.adopt(...args),
            prepare(...args: Parameters<typeof backend.prepare>) {
              invalidations.push(args[0].invalidation);
              return backend.prepare(...args);
            },
            settle: (...args: Parameters<typeof backend.settle>) => backend.settle(...args),
            close: () => backend.close(),
            get closed() {
              return backend.closed;
            },
          }),
        });
      },
    });
    const context = baseContext(factory.authorityId);
    const module = (path: string, text: string) =>
      Object.freeze({ path, kind: "module" as const, bytes: new TextEncoder().encode(text) });
    const server = (imports: string, body: string) =>
      `"use server";\nimport { ${imports} } from "karst/db";\n${body}`;
    // Only `src/schema.ts` changes; it declares all three collections. `notes.task -> tasks`, and
    // `clients` stands alone. `rows`, `notes`, `labeled` and `clients` name one collection each by
    // a literal; `rolled` reads `tasks` with a rollup from `notes`, which `tasks` does not reach; `title` and `client-names` see the typings only through an imported module's
    // inferred result; `variable` and `type-args` cannot be narrowed; `named` names the global
    // registry; `seed` sees none of it.
    const source = (schema: string) =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: Object.freeze([
          module(
            "src/client-names.ts",
            `import { clients } from "./clients";
export async function names(): Promise<string[]> {
  return (await clients()).map((row) => row.name ?? "");
}
`,
          ),
          module(
            "src/clients.ts",
            server(
              "find",
              `export async function clients() {
  return find({ collection: "clients" });
}
`,
            ),
          ),
          module(
            "src/labeled.ts",
            server(
              "find",
              `export async function firstLabel(): Promise<string> {
  const rows = await find({ collection: "notes", labels: true });
  return rows[0]?._labels.taskId?.label ?? "";
}
`,
            ),
          ),
          module(
            "src/named.ts",
            'export const titleKind: KarstCollectionRegistry["tasks"]["title"]["type"] = "text";\n',
          ),
          module(
            "src/notes.ts",
            server(
              "count",
              `export async function openNotes(): Promise<number> {
  return count({ collection: "notes", where: { task: { title: { equals: "open" } } } });
}
`,
            ),
          ),
          module(
            "src/rows.ts",
            server(
              "find",
              `export async function rows() {
  return find({ collection: "tasks" });
}
export async function titles(): Promise<(string | null)[]> {
  return (await rows()).map((row) => row.title);
}
`,
            ),
          ),
          module(
            "src/rolled.ts",
            server(
              "find",
              `export async function noteCounts(): Promise<number[]> {
  const rows = await find({ collection: "tasks", rollups: { noteWeight: { from: "notes", on: "taskId", sum: "weight" } } });
  return rows.map((row) => row._rollups.noteWeight);
}
`,
            ),
          ),
          module("src/schema.ts", `import { collection } from "karst/db";\n${schema}`),
          module("src/seed.ts", "export const seed: number = 1;\n"),
          module(
            "src/title.ts",
            `import { rows } from "./rows";
export async function firstTitle(): Promise<string> {
  return (await rows())[0]?.title ?? "";
}
`,
          ),
          module(
            "src/type-args.ts",
            server(
              "count",
              `export async function clientCount(): Promise<number> {
  return count<"clients" | "notes">({ collection: "clients" });
}
`,
            ),
          ),
          module(
            "src/variable.ts",
            server(
              "count",
              `export async function total(name: "clients" | "tasks"): Promise<number> {
  return count({ collection: name });
}
`,
            ),
          ),
        ]),
      });
    const factsFor = async (
      schema: string,
      predecessorFacts?: Awaited<ReturnType<typeof deriveColdProjectFacts>>["facts"],
    ) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(schema),
            assets: { revision: 1, assets: [] },
            derivationContext: context,
            ...(predecessorFacts === undefined
              ? {}
              : { predecessorFacts, changedSourcePaths: ["src/schema.ts"] }),
          },
          new AbortController().signal,
        )
      ).facts;
    // The complete check of the same candidate on a fresh backend: the verdict to match.
    const completeVerdict = async (facts: Awaited<ReturnType<typeof factsFor>>) => {
      const fresh = createProjectInstalledCheckerVerdictProviderV1(factory);
      try {
        const opened = await fresh.opening(facts, [], new AbortController().signal);
        expect(opened.kind === "checked" || opened.kind === "refused").toBe(true);
        return opened.kind === "refused"
          ? { kind: "refused", diagnostics: opened.diagnostics }
          : { kind: opened.kind, diagnostics: [] };
      } finally {
        await fresh.reset();
      }
    };
    const tasks = (fields: string, title = "title") =>
      `export const Tasks = collection("tasks", { ${fields} }, { title: "${title}" });\n`;
    const clients = (fields: string) =>
      `export const Clients = collection("clients", { ${fields} });\n`;
    const notes = (weight = "number") =>
      `export const Notes = collection("notes", { body: { type: "text" }, weight: { type: "${weight}" }, task: { type: "relationship", collection: "tasks" } });\n`;
    const taskFields = 'title: { type: "text", required: true }, rank: { type: "number" }';
    const clientFields = 'name: { type: "text", required: true }';
    // Every typings change queries the schema module (changed), `named` (global registry) and
    // the two modules that cannot be narrowed.
    const always = ["src/named.ts", "src/schema.ts", "src/type-args.ts", "src/variable.ts"];
    const sorted = (paths: readonly string[]) => [...paths].sort();
    // `tasks` changed: `notes` reaches it through `notes.task`.
    const tasksAffected = sorted([
      ...always,
      "src/labeled.ts",
      "src/notes.ts",
      "src/rolled.ts",
      "src/rows.ts",
      "src/title.ts",
    ]);
    const clientsAffected = sorted([...always, "src/client-names.ts", "src/clients.ts"]);
    // No collection points at `notes`; `rolled`'s rollup reads it.
    const notesAffected = sorted([...always, "src/labeled.ts", "src/notes.ts", "src/rolled.ts"]);
    const provider = createProjectInstalledCheckerVerdictProviderV1(factory);
    try {
      let acceptedFacts = await factsFor(tasks(taskFields) + clients(clientFields) + notes());
      const opening = await provider.opening(acceptedFacts, [], new AbortController().signal);
      if (opening.kind !== "checked")
        throw new Error(JSON.stringify("diagnostics" in opening ? opening.diagnostics : opening));
      expect(await provider.settle(opening.candidate, "accepted")).toMatchObject({
        kind: "settled",
      });
      const edits = [
        {
          name: "a tasks field added",
          schema:
            tasks(`${taskFields}, done: { type: "boolean" }`) + clients(clientFields) + notes(),
          queried: tasksAffected,
          refusedIn: [],
        },
        {
          name: "a clients field added",
          schema:
            tasks(`${taskFields}, done: { type: "boolean" }`) +
            clients(`${clientFields}, email: { type: "text" }`) +
            notes(),
          queried: clientsAffected,
          refusedIn: [],
        },
        {
          name: "a tasks field's type changed",
          schema:
            tasks('title: { type: "number", required: true }, rank: { type: "number" }') +
            clients(`${clientFields}, email: { type: "text" }`) +
            notes(),
          queried: tasksAffected,
          refusedIn: [
            "src/labeled.ts",
            "src/named.ts",
            "src/notes.ts",
            "src/rows.ts",
            "src/title.ts",
          ],
        },
        {
          name: "the tasks title changed",
          schema:
            tasks(`${taskFields}, done: { type: "boolean" }`, "rank") +
            clients(`${clientFields}, email: { type: "text" }`) +
            notes(),
          queried: tasksAffected,
          refusedIn: ["src/labeled.ts"],
        },
        {
          // Only `rolled` sums it; `tasks` does not reach `notes`, so only the rollup's `from` puts
          // `rolled` in the re-check set.
          name: "a notes field a rollup sums made text",
          schema:
            tasks(`${taskFields}, done: { type: "boolean" }`) +
            clients(`${clientFields}, email: { type: "text" }`) +
            notes("text"),
          queried: notesAffected,
          refusedIn: ["src/rolled.ts"],
        },
        {
          // `type-args` names only `clients` by its literal; its type arguments reach `notes`.
          name: "the notes collection removed",
          schema:
            tasks(`${taskFields}, done: { type: "boolean" }`) +
            clients(`${clientFields}, email: { type: "text" }`),
          queried: notesAffected,
          refusedIn: ["src/labeled.ts", "src/notes.ts", "src/rolled.ts", "src/type-args.ts"],
        },
        {
          name: "the clients collection removed",
          schema: tasks(`${taskFields}, done: { type: "boolean" }`) + notes(),
          queried: clientsAffected,
          refusedIn: [
            "src/client-names.ts",
            "src/clients.ts",
            "src/type-args.ts",
            "src/variable.ts",
          ],
        },
      ];
      for (const edit of edits) {
        const facts = await factsFor(edit.schema, acceptedFacts);
        const prepared = invalidations.length;
        const attempt = await provider.successor(
          acceptedFacts,
          facts,
          [],
          new AbortController().signal,
        );
        const complete = await completeVerdict(facts);
        expect(invalidations.slice(prepared), edit.name).toEqual([
          { kind: "affected", paths: edit.queried },
        ]);
        if (attempt.kind === "checked") {
          expect(attempt.candidate.invalidationKind, edit.name).toBe("affected");
          expect(attempt.candidate.queriedPaths, edit.name).toEqual(edit.queried);
          expect(complete, edit.name).toEqual({ kind: "checked", diagnostics: [] });
          expect(edit.refusedIn, edit.name).toEqual([]);
          expect(await provider.settle(attempt.candidate, "accepted")).toMatchObject({
            kind: "settled",
          });
          acceptedFacts = facts;
        } else {
          expect(attempt.kind, edit.name).toBe("refused");
          if (attempt.kind !== "refused") return;
          expect(complete, edit.name).toEqual({
            kind: "refused",
            diagnostics: attempt.diagnostics,
          });
          expect(
            [...new Set(attempt.diagnostics.map((row) => ("file" in row ? row.file : "")))].sort(),
            edit.name,
          ).toEqual(edit.refusedIn);
        }
      }
    } finally {
      await provider.reset();
    }
  }, 240_000);

  test("binds catalog runtime membership without guidance identity", async () => {
    const catalog = SolidCatalogSurface.open();
    const projectedCatalog = (
      knowledgeId: string,
      membershipId: string,
      componentNames: readonly string[] = catalog.componentNames,
    ): SolidCatalogSurface =>
      new Proxy(catalog, {
        get(target, property) {
          if (property === "knowledgeId") return knowledgeId;
          if (property === "membershipId") return membershipId;
          if (property === "componentNames") return componentNames;
          return Reflect.get(target, property, target);
        },
      });
    const finalDerivation = Object.freeze({
      parserVersion: "6.0.1",
      installedAuthorityId: `b3:${"1".repeat(32)}` as `b3:${string}`,
      runtimeInstalledGraphIdentity: `b3:${"2".repeat(32)}` as `b3:${string}`,
      clientLibraryHash: `b3:${"3".repeat(32)}`,
      clientLibraryUrl: `/m/b3-${"3".repeat(32)}.js`,
      libraryPartitionIdentity: `b3:${"6".repeat(32)}`,
      styleAuthorityId: `b3:${"4".repeat(32)}`,
      styleSafetyPolicyId: `b3:${"5".repeat(32)}`,
    });
    const contextFor = (solidCatalog: SolidCatalogSurface) =>
      projectBaseDerivationContextV1(Object.freeze({ solidCatalog, finalDerivation }), "nf");
    const baseline = contextFor(catalog);
    const guidanceChanged = contextFor(
      projectedCatalog(`b3:${"a".repeat(64)}`, `b3:${"b".repeat(64)}`),
    );
    expect(guidanceChanged.catalogContracts.authorityId).toBe(
      baseline.catalogContracts.authorityId,
    );
    expect(guidanceChanged.id).toBe(baseline.id);

    const membershipChanged = contextFor(
      projectedCatalog(
        catalog.knowledgeId,
        catalog.membershipId,
        Object.freeze([...catalog.componentNames, "RuntimeMember"].sort()),
      ),
    );
    expect(membershipChanged.catalogContracts.authorityId).not.toBe(
      baseline.catalogContracts.authorityId,
    );
    expect(membershipChanged.id).not.toBe(baseline.id);

    // Authoring preferences affect source preparation, not derivation or admitted execution identity.
    const authoring = (autoRepair: boolean, autoReprint: boolean) =>
      projectBaseDerivationContextV1(
        Object.freeze({ solidCatalog: catalog, finalDerivation }),
        "nf",
        Object.freeze({ autoRepair, autoReprint }),
      );
    expect(authoring(false, false).id).toBe(baseline.id);
    const repaired = authoring(true, false);
    expect(repaired.preparationAlgorithm.authorityId).toBe(
      baseline.preparationAlgorithm.authorityId,
    );
    expect(repaired.catalogContracts.authorityId).toBe(baseline.catalogContracts.authorityId);
    expect(repaired.id).toBe(baseline.id);
    expect(authoring(true, true).id).toBe(repaired.id);
  });

  test("selects one checker per configuration and resolves roster evidence beside it", async () => {
    const found = await sharedFixture();
    const initial = acquire(found);
    const owner = createInstalledCheckerSelectionOwnerV1(found.dependencies, SERVING_PROJECTION, {
      checker: "tsrs",
    });
    try {
      const context = baseContext(initial.authorityId);
      const selected = owner.select(context);
      expect(selected.factory.authorityId).toBe(initial.authorityId);
      expect(selected.context.catalogContracts.authorityId).toBe(
        context.catalogContracts.authorityId,
      );
      expect(selected.context.correspondenceImpact.authorityId).toBe(
        context.correspondenceImpact.authorityId,
      );
      expect(selected.context.parserCompiler.components.map((row) => row.name)).toEqual([
        "installed-checker-parser-compiler",
        "test-parser",
      ]);
      expect(selected.context.importResolution.components.map((row) => row.name)).toEqual([
        "installed-checker-ecosystem-membership",
        "test-import-resolution",
      ]);
      expect(owner.select(context)).toBe(selected);
      // A selected context selects itself.
      expect(owner.select(selected.context).context.id).toBe(selected.context.id);
      // The roster names evidence only: every roster gets the context's backend.
      const withRoster = await owner.backendSelector.select(["@kobalte/core/button"], context);
      expect(withRoster.factory).toBe(selected.factory);
      expect(withRoster.evidence).toEqual({
        installedGraphIdentity: ecosystemGraphIdentity(found.dependencies.identity, [
          "@kobalte/core/button",
        ]),
        sortedRequestedSpecifiers: ["@kobalte/core/button"],
      });
      const empty = await owner.backendSelector.select([], context);
      expect(empty).toEqual({ factory: selected.factory, evidence: null });
      // File pages declare `virtual:file-routes`: another authority and parser-compiler.
      const { id: _id, ...unresolved } = context;
      const filePages = owner.select(
        resolvedDerivationContextV1({
          ...unresolved,
          admissionConfiguration: Object.freeze({
            ...unresolved.admissionConfiguration,
            routing: Object.freeze({ directory: "app/routes", pages: "files" as const }),
          }),
        }),
      );
      expect(filePages.factory.authorityId).not.toBe(selected.factory.authorityId);
      expect(filePages.context.parserCompiler.authorityId).not.toBe(
        selected.context.parserCompiler.authorityId,
      );
      const browserBase = projectBaseDerivationContextV1(
        {
          solidCatalog: SolidCatalogSurface.open(),
          finalDerivation: {
            parserVersion: "6.0.1",
            installedAuthorityId: `b3:${"1".repeat(32)}` as `b3:${string}`,
            runtimeInstalledGraphIdentity: `b3:${"2".repeat(32)}` as `b3:${string}`,
            clientLibraryHash: `b3:${"3".repeat(32)}`,
            clientLibraryUrl: `/m/b3-${"3".repeat(32)}.js`,
            libraryPartitionIdentity: `b3:${"6".repeat(32)}`,
            styleAuthorityId: `b3:${"4".repeat(32)}`,
            styleSafetyPolicyId: `b3:${"5".repeat(32)}`,
            serverModuleContextMode: "explicit-browser",
          },
        },
        "nf",
      );
      const browserSelected = owner.select(browserBase);
      const browserParser = browserBase.parserCompiler.components.find(
        (row) => row.name === "project-parser-compiler",
      );
      expect(
        browserSelected.context.parserCompiler.components.find(
          (row) => row.name === "project-parser-compiler",
        )?.contentId,
      ).toBe(browserParser?.contentId);
      expect(browserSelected.context.id).not.toBe(selected.context.id);
    } finally {
      await owner.close();
    }
  }, 60_000);
});

describe("installed Strada authority", () => {
  // One Strada-bearing installation shared by every case.
  let strada: Promise<InstalledCheckerFixture> | undefined;
  const stradaFixture = (): Promise<InstalledCheckerFixture> =>
    (strada ??= (async () => {
      const root = await mkdtemp(join(tmpdir(), "karst-installed-strada-authority-"));
      await installTestReleasePackages(root);
      return Object.freeze({
        root,
        dependencies: await installTestDependencies(root, undefined, { strada: true }),
      });
    })());
  afterAll(async () => {
    if (strada !== undefined) await rm((await strada).root, { recursive: true, force: true });
  });

  test("refuses an installation whose TypeScript 6 is not exactly 6.0.3", async () => {
    const found = await stradaFixture();
    const manifest = join(found.root, "node_modules/karst/dist/typescript/package.json");
    const original = await readFile(manifest, "utf8");
    await writeFile(manifest, original.replace('"version": "6.0.3"', '"version": "6.0.2"'));
    let failure: unknown;
    try {
      acquire(found, "strada");
    } catch (error) {
      failure = error;
    } finally {
      await writeFile(manifest, original);
    }
    expect(failure).toBeInstanceOf(InstalledCheckerAuthorityError);
    expect(failure).toMatchObject({
      code: "KST_TYPE_CHECKER_FAILED",
      reason: expect.stringMatching(/is 6\.0\.2, not 6\.0\.3/u),
    });
  }, 120_000);

  test("acquires the release server and the release's TypeScript 6 with the shared installed inputs", async () => {
    const found = await stradaFixture();
    const acquired = acquire(found, "strada");
    const tsrs = acquire(found);
    const authority = acquired.authority;
    if (authority.checker !== "strada") throw new Error("expected the Strada authority");
    expect(authority).toMatchObject({
      checker: "strada",
      compilerName: "typescript",
      compilerVersion: "6.0.3",
      serverRevision: 1,
      protocol: "lsp-stdio-v1",
    });
    expect(authority.executableFile).toBe(
      await realpath(join(found.root, "node_modules/karst/dist/strada-lsp-server.js")),
    );
    // The release's own patched compiler, with its `lib/` declarations.
    const compilerRoot = await realpath(join(found.root, "node_modules/karst/dist/typescript"));
    expect(authority.compilerDirectory).toBe(compilerRoot);
    expect(
      (await readdir(join(compilerRoot, "lib"))).filter((path) => /^lib\..+\.d\.ts$/u.test(path))
        .length,
    ).toBeGreaterThan(100);
    for (const shared of [
      "installedRoot",
      "dependencyIdentity",
      "compilerIdentity",
      "fileRoutes",
      "projectDialect",
    ] as const) {
      expect(authority[shared]).toEqual(tsrs.authority[shared]);
    }
    expect(acquired.authorityId).toBe(installedCheckerAuthorityDescriptorV1(authority).authorityId);
    expect(acquired.authorityId).not.toBe(tsrs.authorityId);
    expect(acquired.parserCompilerAuthorityId).not.toBe(tsrs.parserCompilerAuthorityId);
    // The dependency identity names the installed files: a fresh read of the same files reuses it.
    expect(
      installedTypeCheckerAuthority(
        await testProjectDependencies(found.root),
        false,
        PROJECT_DIALECT,
        "strada",
      ),
    ).toBe(acquired);
  }, 120_000);

  test("selects per-checker contexts and runs Strada through the injected launcher", async () => {
    const found = await stradaFixture();
    const launches: LaunchInput[] = [];
    const owners = (["strada", "tsrs"] as const).map((checker) =>
      createInstalledCheckerSelectionOwnerV1(found.dependencies, SERVING_PROJECTION, {
        checker,
        editorTypings: false,
        launcher: recordingLauncher(launches),
      }),
    );
    try {
      const [stradaOwner, tsrsOwner] = owners as [(typeof owners)[0], (typeof owners)[0]];
      const context = projectBaseDerivationContextV1(
        {
          solidCatalog: SolidCatalogSurface.open(),
          finalDerivation: {
            parserVersion: "6.0.1",
            installedAuthorityId: `b3:${"1".repeat(32)}` as `b3:${string}`,
            runtimeInstalledGraphIdentity: `b3:${"2".repeat(32)}` as `b3:${string}`,
            clientLibraryHash: `b3:${"3".repeat(32)}`,
            clientLibraryUrl: `/m/b3-${"3".repeat(32)}.js`,
            libraryPartitionIdentity: `b3:${"6".repeat(32)}`,
            styleAuthorityId: `b3:${"4".repeat(32)}`,
            styleSafetyPolicyId: `b3:${"5".repeat(32)}`,
          },
        },
        "nf",
      );
      const selectedStrada = stradaOwner.select(context);
      const selectedTsrs = tsrsOwner.select(context);
      expect(selectedStrada.factory.authorityId).toBe(acquire(found, "strada").authorityId);
      expect(selectedTsrs.factory.authorityId).toBe(acquire(found, "tsrs").authorityId);
      expect(selectedStrada.context.id).not.toBe(selectedTsrs.context.id);
      expect(selectedStrada.context.parserCompiler.authorityId).not.toBe(
        selectedTsrs.context.parserCompiler.authorityId,
      );

      const created = await selectedStrada.factory.create();
      expect(created.kind, JSON.stringify(created)).toBe("ready");
      if (created.kind === "ready") await created.backend.close();
      // The Strada server is a runtime script; the image build host injects its own launcher for it.
      expect(launches.map((launch) => launch.program.kind)).toEqual(["runtime-script"]);
    } finally {
      await Promise.all(owners.map((owner) => owner.close()));
    }
  }, 120_000);
});

describe("installed tsrs authority", () => {
  // Refusal cases edit and restore this one; nothing acquires from it successfully.
  let mutable: Promise<InstalledCheckerFixture> | undefined;
  const mutableFixture = (): Promise<InstalledCheckerFixture> =>
    (mutable ??= (async () => {
      const root = await mkdtemp(join(tmpdir(), "karst-installed-tsrs-refusal-"));
      await installTestReleasePackages(root);
      return Object.freeze({ root, dependencies: await installTestDependencies(root) });
    })());
  afterAll(async () => {
    if (mutable !== undefined) await rm((await mutable).root, { recursive: true, force: true });
  });

  const refusal = async (
    path: string,
    edit: (manifest: Record<string, unknown>) => void | "remove",
  ) => {
    const found = await mutableFixture();
    const manifest = join(found.root, "node_modules", path, "package.json");
    const original = await readFile(manifest, "utf8");
    const parsed = JSON.parse(original) as Record<string, unknown>;
    // The installed manifest is a link to the fixture's shared read-only template: each edit
    // replaces the root's link with its own file.
    await rm(manifest);
    if (edit(parsed) !== "remove") await writeFile(manifest, JSON.stringify(parsed));
    try {
      acquire(found, "tsrs");
    } catch (error) {
      return error;
    } finally {
      await rm(manifest, { force: true });
      await writeFile(manifest, original);
    }
    throw new Error("expected the tsrs authority to refuse");
  };

  test("refuses a tsrs package or platform package of another version, a missing package and an unbuilt host", async () => {
    const expectRefusal = (failure: unknown, reason: RegExp) => {
      expect(failure).toBeInstanceOf(InstalledCheckerAuthorityError);
      expect(failure).toMatchObject({
        code: "KST_TYPE_CHECKER_FAILED",
        reason: expect.stringMatching(reason),
      });
    };
    const version = await refusal("tsrs", (manifest) => {
      manifest.version = "0.17.0";
    });
    expectRefusal(version, /installed tsrs package is 0\.17\.0, not 0\.23\.0-ts7\.1\.0-beta/u);
    // A refusal retains the partial acquisition work.
    expect((version as InstalledCheckerAuthorityError).work.fileReadsCompleted).toBeGreaterThan(0);
    expectRefusal(
      await refusal(TEST_TSRS_PLATFORM_PACKAGE, (manifest) => {
        manifest.version = "0.17.0";
      }),
      /installed tsrs platform package is 0\.17\.0, not /u,
    );
    expectRefusal(
      await refusal("tsrs", () => "remove"),
      /installed tsrs package is not installed/u,
    );
    expectRefusal(
      await refusal(TEST_TSRS_PLATFORM_PACKAGE, () => "remove"),
      /installed tsrs platform package is not installed/u,
    );
    // tsrs names the hosts it builds for; this one is dropped from its roster.
    expectRefusal(
      await refusal("tsrs", (manifest) => {
        delete (manifest.optionalDependencies as Record<string, string>)[
          TEST_TSRS_PLATFORM_PACKAGE
        ];
      }),
      /has no platform package for this host \(@tsrs\/linux-x64-gnu\)/u,
    );
  }, 120_000);
});

describe("installed package types", () => {
  test("read the Solid and router declarations from the installed tree, once per dependency state", async () => {
    const found = await sharedFixture();
    const types = installedPackageTypesV1(found.dependencies);
    expect(installedPackageTypesV1(found.dependencies)).toBe(types);
    expect(types).toEqual({ root: found.root, identity: found.dependencies.identity });
    // Reference analysis types a keyed For child and a router hook from the installed files.
    const page =
      'import { For } from "solid-js";\nimport { useParams } from "@solidjs/router";\n' +
      "type Row = { id: string };\nconst rows: Row[] = [];\nexport function Page() {\n  const params = useParams();\n" +
      "  return <For each={rows} keyed={(row) => row.id}>{(row) => <p>{row().id}{params.id}</p>}</For>;\n}\n";
    const project = new SourceTypeProjectV1([["src/Page.tsx", page]], types);
    expect(project.typeAt("src/Page.tsx", page.indexOf("(row) => <p>") + 1).text).toBe(
      "Accessor<Row>",
    );
    expect(project.typeAt("src/Page.tsx", page.indexOf("params =")).any).toBe(false);
  });
});
