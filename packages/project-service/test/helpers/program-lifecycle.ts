/**
 * Shared harness of the program real-service tests: one project runtime per
 * case (real accepted history, program store, reconciler, activation owner, host child and
 * gateway), source submission through the authoring engine, program saves, durable program
 * records on disk, and gateway clients driven as a page drives them.
 */
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect } from "vitest";
import { encodeTransportTuple, decodeOperationResult } from "@karst/server-operation";

import {
  INTERPRETED_HAVE_HEADER_V1,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  ownProjectBrowserSnapshotV1,
  type ProjectBrowserReleaseV1,
} from "@karst/browser-shell/project-browser-protocol";
import { ownProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import { PROGRAM_PATHS_V1 } from "@karst/browser-shell/program-protocol";
import type {
  AcceptedProjectProgressEventV1,
  BoundProjectChange,
  SourceChangeV1,
} from "@karst/authoring/project-session";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { programSuccessorFacts } from "./program-successor";

import { createProjectAgentCompositionMaterial } from "../../src/agent-composition.js";
import { type ClassifierQuestion } from "@karst/classifier/client";
import { classifierStoresAt, piAgentDirectoryPaths } from "../../src/classifier-stores.js";
import { savePiApiKey } from "./classifier-test-stores.js";
import { DEFAULT_CLASSIFIER_SETTINGS } from "@karst/classifier/settings-store";
import { createProjectCatalogServing } from "../../src/catalog-serving.js";
import { reserveLoopbackPort } from "../../src/local-process-lifecycle.js";
import type { ProgramSourceFile } from "@karst/authoring-surface/program-id";
import { programStoreDirectory, type ProgramRevisionId } from "../../src/program-store.js";
import { nodeProjectRootFileSystem } from "../../src/node-adapters.js";
import { validateProjectRoot } from "../../src/project-root.js";
import { createProjectService, type RunningProjectService } from "../../src/project-service.js";
import {
  createProjectRuntimeOpening,
  type ProjectRuntimeDependencies,
  type ProjectRuntimeState,
} from "../../src/runtime.js";
import { testBoundaryMode } from "./boundary-mode.js";
import {
  installTestDependencies,
  installTestBuiltCatalog,
  installTestReleasePackages,
  installTestHelmExport,
  installTestPrograms,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  testRuntimeAuthority,
  type ExactFixturePackage,
} from "../project-dependencies-fixture.js";
import { installTypedCatalogDeclarations } from "../typed-catalog-fixture.js";

export type Selector = AcceptedProjectRevisionSelectorV2;

let root: string | undefined;
let running: RunningProjectService | undefined;

/** For `afterEach`: closes the open runtime and removes the project directory. */
export async function cleanupLifecycle(): Promise<void> {
  await running?.close().catch(() => undefined);
  running = undefined;
  if (root !== undefined) {
    // A lease or socket whose owner ended unclosed keeps its private directory locked (0500).
    for (const entry of await readdir(join(root, ".karst"), { recursive: true }).catch(() => []))
      await chmod(join(root, ".karst", entry), 0o700).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
  root = undefined;
}

/** A native-filesystem project with `sources` (paths relative to the project root). */
export async function lifecycleFixture(
  sources: Readonly<Record<string, string>>,
  configuration: Readonly<Record<string, unknown>> = {},
  ecosystemSpecifiers: readonly string[] = [],
  options: {
    readonly programs?: boolean;
    readonly builtCatalog?: boolean;
    /** With `builtCatalog`: the release-emitted catalog declarations instead of `any` stubs. */
    readonly typedCatalog?: boolean;
    readonly helm?: boolean;
    /** Further npm packages installed into the project. */
    readonly packages?: readonly ExactFixturePackage[];
  } = {},
) {
  root = await mkdtemp(join(tmpdir(), "karst-program-l4-"));
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: process.env.KARST_TEST_DATABASE_KIND ?? "sqlite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
      ...configuration,
    }),
  );
  for (const [path, source] of Object.entries(sources)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  await installTestReleasePackages(root);
  if (options.programs === true) await installTestPrograms(root);
  // An installed Lucide is the release's: the catalog imports it rather than bundling its own.
  if (options.builtCatalog === true)
    await installTestBuiltCatalog(root, {
      externalLucide: options.packages?.some(({ name }) => name === "@lucide/solid") === true,
    });
  const catalog =
    options.typedCatalog === true ? await installTypedCatalogDeclarations(root) : undefined;
  if (options.helm === true) await installTestHelmExport(root);
  const declarationPackages = [...(catalog?.packages ?? []), ...(options.packages ?? [])];
  const installed = await installTestDependencies(
    root,
    catalog?.edges,
    declarationPackages.length === 0 ? {} : { declarationPackages },
  );
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  return { project, installed, browserPort: await reserveLoopbackPort() };
}

export type Fixture = Awaited<ReturnType<typeof lifecycleFixture>>;
export type Overrides = Partial<
  Pick<
    ProjectRuntimeDependencies,
    | "programStoreFileSystem"
    | "helmLaunch"
    | "classifierClient"
    | "deliveryFaults"
    | "onHostProcessCreated"
    | "onRuntimeSuccessorActivated"
    | "activity"
    | "programGraceMs"
    | "clientGraceMs"
  >
>;

export async function startRuntime(selected: Fixture, overrides: Overrides = {}) {
  const { project, installed, browserPort } = selected;
  const catalog = createProjectCatalogServing();
  const createOpening = createProjectRuntimeOpening({
    projectDependencies: installed,
    installedRuntimeAuthority: testRuntimeAuthority(installed),
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs: 120_000,
    browserPort,
    agentCompositionMaterial: createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: project.configuration,
      configurationPath: project.configurationPath,
      clientEnabled: true,
      servingProjection: catalog.servingProjection,
      guidanceServing: catalog.guidanceServing,
      guidanceFor: catalog.forGuidance,
    }),
    boundaryMode: testBoundaryMode(),
    ...overrides,
  });
  let runtime: ProjectRuntimeState | undefined;
  running = await createProjectService({
    createMutableStateOpening(projectRoot, lease) {
      const opening = createOpening(projectRoot, lease);
      return {
        async open() {
          runtime = (await opening.open()) as ProjectRuntimeState;
          return runtime;
        },
        rollback: () => opening.rollback(),
      };
    },
  }).start({ project });
  if (runtime === undefined) throw new Error("fixture did not open its project runtime");
  const ready = runtime;
  if (
    ready.session.kind !== "ready" ||
    ready.programs === undefined ||
    ready.programReconciler === undefined ||
    ready.programActivations === undefined ||
    ready.programHistory === undefined
  ) {
    throw new Error("the runtime has no ready program ports");
  }
  const session = ready.session;
  const events: AcceptedProjectProgressEventV1[] = [];
  session.observeAcceptedProgress((event) => {
    events.push(event);
  });
  return {
    service: running,
    runtime: ready,
    session,
    history: session.acceptedHistory,
    programs: ready.programs,
    reconciler: ready.programReconciler,
    owner: ready.programActivations,
    programHistory: ready.programHistory,
    events,
  };
}

export type Lane = Awaited<ReturnType<typeof startRuntime>>;

/** Close the runtime (a crash when a fault is armed); the directory stays for a restart. */
export async function stop(): Promise<void> {
  const service = running;
  running = undefined;
  await service?.close();
}

export function selectorOf(value: {
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
}): Selector {
  return {
    acceptedRevisionId: value.acceptedRevisionId,
    acceptedRecordId: value.acceptedRecordId,
  } as Selector;
}

export async function waitForServed(lane: Lane, seq: number): Promise<Selector> {
  try {
    await expect
      .poll(async () => (await lane.runtime.status()).delivery, { timeout: 90_000, interval: 100 })
      .toMatchObject({ kind: "served", acceptedHead: { seq } });
  } catch (error) {
    throw new Error(
      `delivery did not serve sequence ${seq}: ${JSON.stringify(await lane.runtime.status())}`,
      { cause: error },
    );
  }
  const accepted = lane.history.accepted();
  if (accepted === null) throw new Error("no accepted revision");
  return selectorOf(accepted);
}

/**
 * Replace existing source files, and create the `created` ones, through the real authoring engine;
 * resolves once accepted (logical).
 */
export async function submitSource(
  lane: Lane,
  label: string,
  changes: Readonly<Record<string, string>>,
  created: Readonly<Record<string, string>> = {},
  removed: readonly string[] = [],
) {
  const snapshot = lane.session.acceptedSnapshot();
  const loaded = await lane.history.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const priorByPath = new Map(loaded.material.source.files.map((file) => [file.path, file]));
  const change: BoundProjectChange = Object.freeze({
    kind: "source-change",
    version: 1,
    basis: snapshot,
    changes: Object.freeze([
      ...(await Promise.all(
        Object.entries(changes).map(async ([path, source]) => {
          const prior = priorByPath.get(path);
          if (prior === undefined) throw new Error(`accepted source is unavailable at ${path}`);
          return Object.freeze({
            operation: "replace-source-unit" as const,
            path: prior.path,
            expectedContentHash: await sourceContentHash(prior.bytes),
            source: new TextEncoder().encode(source),
          });
        }),
      )),
      ...Object.entries(created).map(([path, source]) => {
        if (priorByPath.has(path)) throw new Error(`accepted source already has ${path}`);
        return Object.freeze({
          operation: "create-source-unit" as const,
          path,
          source: new TextEncoder().encode(source),
        });
      }),
      ...(await Promise.all(
        removed.map(async (path) => {
          const prior = priorByPath.get(path);
          if (prior === undefined) throw new Error(`accepted source is unavailable at ${path}`);
          return Object.freeze({
            operation: "remove-source-unit" as const,
            path: prior.path,
            expectedContentHash: await sourceContentHash(prior.bytes),
          });
        }),
      )),
    ]) as SourceChangeV1["changes"],
  });
  const result = await lane.session.useAuthoring(({ engine }) =>
    engine.run({
      toolName: "patch.apply",
      transport: "mcp",
      invocationId: hashCanonicalId("ati1_b3:", new TextEncoder().encode(label)),
      requestBytes: new TextEncoder().encode(label),
      plan: async () => ({ kind: "changes", changes: change.changes as never }),
    }),
  );
  if (result.kind !== "accepted")
    throw new Error(`source change ${label} was not accepted: ${JSON.stringify(result)}`);
  return selectorOf(result.accepted);
}

/** Create or update `programId`, retrying only "source not durable yet" (KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE). */
export async function save(
  lane: Lane,
  programId: string,
  files: readonly ProgramSourceFile[],
  expectedHead?: string,
) {
  let result: Awaited<ReturnType<Lane["programs"]["create"]>> | undefined;
  await expect
    .poll(
      async () => {
        result =
          expectedHead === undefined
            ? await lane.programs.create({ programId, files })
            : await lane.programs.update({
                programId,
                expectedHead: expectedHead as ProgramRevisionId,
                files,
              });
        return result.kind === "refused" &&
          result.diagnostics.length > 0 &&
          result.diagnostics.every(
            (row) =>
              row.code === "KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE" &&
              row.repair.params?.reason === "accepted-source-absent",
          )
          ? "waiting"
          : "settled";
      },
      { timeout: 60_000, interval: 100 },
    )
    .toBe("settled");
  return result!;
}

export async function saved(
  lane: Lane,
  programId: string,
  files: readonly ProgramSourceFile[],
  expectedHead?: string,
) {
  const result = await save(lane, programId, files, expectedHead);
  if (result.kind !== "saved") throw new Error(`Program save refused: ${JSON.stringify(result)}`);
  return result;
}

/** Activate the program (as a page opening it does) until it is eligible at `selector` with `head`. */
export async function eligibleAt(lane: Lane, programId: string, selector: Selector, head: string) {
  await expect
    .poll(
      async () => {
        const answer = await lane.reconciler.eligibility(programId as never, { activate: true });
        return answer.kind === "missing" || answer.kind === "ended"
          ? null
          : { eligibility: answer.kind, head: answer.head, selector: answer.selector };
      },
      { timeout: 60_000, interval: 100 },
    )
    .toEqual({ eligibility: "eligible", head, selector });
}

export async function progressed(
  lane: Lane,
  kind: AcceptedProjectProgressEventV1["kind"],
  selector: Selector,
) {
  await expect
    .poll(
      () =>
        lane.events.some(
          (event) =>
            event.kind === kind && event.accepted.acceptedRecordId === selector.acceptedRecordId,
        ),
      { timeout: 60_000, interval: 50 },
    )
    .toBe(true);
}

export const codesOf = async (lane: Lane, programId: string) =>
  (await lane.reconciler.status(programId))?.diagnostics.map((row) => row.code) ?? [];

// ---- durable program records on disk ----

export interface StoredRecord {
  readonly file: string;
  readonly payload: Record<string, unknown>;
}

export async function storedRecords(selected: Fixture, directory: string): Promise<StoredRecord[]> {
  const at = join(programStoreDirectory(selected.project.karstDirectory), directory);
  let names: string[];
  try {
    names = (await readdir(at)).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
  return Promise.all(
    names.map(async (file) => ({
      file,
      payload: (
        JSON.parse(await readFile(join(at, file), "utf8")) as { payload: Record<string, unknown> }
      ).payload,
    })),
  );
}

export const naming = (records: readonly StoredRecord[], selector: Selector) =>
  records.filter((record) => JSON.stringify(record.payload).includes(selector.acceptedRecordId));

// ---- the gateway, as a page drives it ----

export function releaseHeaders(release: ProjectBrowserReleaseV1): Record<string, string> {
  return {
    [PROJECT_BROWSER_PROJECT_HEADER]: release.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: release.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: release.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: release.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: release.stylesheet.digest,
  };
}

export interface Answer {
  readonly status: number;
  readonly body: any;
}

/**
 * One issued browser client of the gateway; `current` is the release it runs until `refresh`. While
 * the gateway (re)activates a release it answers 503 or forgets clients; a page bootstraps again.
 */
export async function browserClient(base: string) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      return await bootstrapClient(base);
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

async function bootstrapClient(base: string) {
  const html = await (await fetch(base)).text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("project bootstrap is absent");
  const bootstrap = ownProjectBrowserBootstrapV1(JSON.parse(payload));
  const clientId = bootstrap.browserClientId;
  let release: ProjectBrowserReleaseV1 | undefined;
  const refresh = async () => {
    const response = await fetch(new URL(bootstrap.paths.snapshot, base), {
      headers: { [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    });
    if (!response.ok)
      throw new Error(`snapshot failed ${response.status} ${await response.text()}`);
    release = ownProjectBrowserSnapshotV1(await response.json()).release;
    return release;
  };
  await refresh();
  const post = async (
    path: string,
    body: unknown,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<Answer> => {
    const response = await fetch(new URL(path, base), {
      method: "POST",
      headers: {
        origin: new URL(base).origin,
        "content-type": "application/json",
        [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
        ...releaseHeaders(release!),
        ...headers,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* an uncoded text refusal */
    }
    return { status: response.status, body: parsed };
  };
  return {
    clientId,
    get current() {
      return release!;
    },
    refresh,
    // A fresh page runs no client record of the program.
    open: (programId: string, waitMs = 5_000) =>
      post(
        PROGRAM_PATHS_V1.open,
        { revision: 1, programId, waitMs },
        { [INTERPRETED_HAVE_HEADER_V1]: "none" },
      ),
    call: (activationId: string, entryId: string, args: readonly unknown[]) =>
      post(PROGRAM_PATHS_V1.call, {
        revision: 1,
        activationId,
        entryId,
        encodedArgs: (() => {
          const result = encodeTransportTuple(args);
          if (!result.ok) throw new Error(result.failure.reason);
          return result.encoded;
        })(),
      }),
    status: (programIds: readonly string[]) =>
      post(PROGRAM_PATHS_V1.status, { revision: 1, programIds }),
    release: (activationIds: readonly string[]) =>
      post(PROGRAM_PATHS_V1.release, { revision: 1, activationIds }),
  };
}

export type Client = Awaited<ReturnType<typeof bootstrapClient>>;

/** Open `programId` and return the activation id with its server entry ids. */
export async function opened(client: Client, programId: string) {
  const answer = await client.open(programId);
  if (answer.status !== 200 || answer.body.kind !== "opened")
    throw new Error(`open refused: ${JSON.stringify(answer)}`);
  const message = programSuccessorFacts(answer.body.successor as object);
  return {
    activationId: answer.body.activationId as string,
    revisionId: answer.body.revisionId as string,
    entries: message.crossHostLinks.map((link) => link.entryId),
    clientImage: message.binding.clientReleaseImageId,
  };
}

export const refusedWith = (answer: Answer, code: string, reason?: string) => {
  expect(answer.status).toBe(409);
  expect(answer.body).toMatchObject({
    kind: "refused",
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code,
        ...(reason === undefined
          ? {}
          : { repair: expect.objectContaining({ params: expect.objectContaining({ reason }) }) }),
      }),
    ]),
  });
};

export const returned = (answer: Answer) => {
  if (answer.status !== 200 || answer.body.kind !== "returned")
    throw new Error(`call failed: ${JSON.stringify(answer)}`);
  const result = decodeOperationResult(answer.body.encodedResult);
  if (!result.ok) throw new Error(result.failure.reason);
  return result.value as string;
};

// ---- the classifier and Helm child, scripted ----

/**
 * Runtime overrides for a classifier-only project: the runtime controller, shared project filler and real
 * activation delivery run; only the classifier's remote answers (`classifierClient`) and Pi's transcript process are scripted.
 */
export async function classifierRuntime(
  selected: Pick<Fixture, "project">,
  classifierClient: NonNullable<Overrides["classifierClient"]>,
): Promise<Overrides> {
  const stores = await classifierTestStores(selected);
  return {
    helmLaunch: {
      classifierStores: () => stores,
      preferences: {
        read: async () => ({
          harness: "pi",
          model: "fake/fake-model",
          reasoning: "low",
        }),
        replace: async () => undefined,
      },
      ambientEnv: { PATH: process.env.PATH, HOME: selected.project.root },
      spawn: (command, env) =>
        spawn(process.execPath, [join(import.meta.dirname, "fake-pi-rpc.mjs"), ...command.argv], {
          cwd: command.cwd,
          env: {
            ...env,
            PI_FAKE_SCENARIO: JSON.stringify({
              initialThinkingLevel: "off",
              availableThinkingLevels: ["off"],
            }),
          },
          stdio: ["pipe", "pipe", "pipe"],
        }),
      piExtensionPath: () => "/opt/karst/pi-mcp-extension.js",
      stopGraceMs: 300,
    },
    classifierClient,
  };
}

/** The classifier's stores of `selected`: the project route `classifier-only` without spell check, and a saved TypeSafe key. */
export async function classifierTestStores(selected: Pick<Fixture, "project">) {
  // Without the wire log: these fixtures assert on every state file that names a program.
  const { wireLog: _wireLog, ...stores } = classifierStoresAt(
    { path: join(selected.project.karstDirectory, "state", "classifier.json") },
    piAgentDirectoryPaths(join(selected.project.root, "agent")),
  );
  await stores.settings.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, spellCheck: false });
  await stores.routes.update((current) => ({ ...current, route: "classifier-only" }));
  await savePiApiKey(selected.project.root, "test-classifier-key");
  return stores;
}

/** The classifier's answer to the question `id`: a choice key, or a Noul's yes (`true`); undefined takes the defaults. */
export type ClassifierPick = (
  question: ClassifierQuestion,
  id: string,
) => string | boolean | undefined;

/**
 * A scripted classifier client: `pick` decides each question; otherwise a Noul says no and a Choice takes
 * `new`, `nothing`, `none` or its first option. Every question's instructions go to `asked`.
 */
export function scriptedClassifier(
  pick: ClassifierPick,
  asked: string[],
): NonNullable<Overrides["classifierClient"]> {
  return {
    egressAvailable: true,
    fetch: async (_url, init) => {
      const request = JSON.parse(init!.body as string) as {
        questions: Record<string, ClassifierQuestion>;
      };
      const answers = Object.fromEntries(
        Object.entries(request.questions).map(([id, question]) => {
          asked.push(question.instructions);
          const picked = pick(question, id);
          if (question.type === "noul")
            return [id, { type: "noul", noul: picked === true ? 1 : 0 }];
          const keys = Object.keys(question.criteria);
          const choice =
            typeof picked === "string"
              ? picked
              : (["new", "nothing", "none"].find((key) => keys.includes(key)) ?? keys[0]!);
          if (!keys.includes(choice))
            throw new Error(`no option ${choice} in ${JSON.stringify(question)}`);
          return [
            id,
            {
              type: "choice",
              choice,
              confidence: 1,
              probabilities: Object.fromEntries(keys.map((key) => [key, key === choice ? 1 : 0])),
            },
          ];
        }),
      );
      return new Response(
        JSON.stringify({
          model: "jev-1.13.0",
          answers,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200 },
      );
    },
  };
}

/**
 * A rule of `ruledClassifier`: questions whose instructions match the pattern get the pick. A string is
 * an option key, `true` a Noul's yes, and a RegExp picks the first option whose criterion matches.
 */
export type ClassifierRule = readonly [RegExp, RegExp | string | boolean];

/**
 * A `ClassifierPick` from `rules` (the first match wins); `kind()` answers the request-kind question
 * ("What is the latest message doing?"). Other questions take `scriptedClassifier`'s defaults.
 */
export function ruledClassifier(
  rules: readonly ClassifierRule[],
  kind: () => string,
): ClassifierPick {
  return (question) => {
    if (question.instructions === "What is the latest message doing?") return kind();
    const pick = rules.find(([pattern]) => pattern.test(question.instructions))?.[1];
    if (!(pick instanceof RegExp)) return pick;
    return question.type === "noul"
      ? undefined
      : Object.entries(question.criteria).find(([, criterion]) => pick.test(criterion ?? ""))?.[0];
  };
}
