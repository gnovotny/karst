/**
 * A history-sourced project run by the real project runtime in this
 * process: its opening file becomes accepted history, and edits are submitted through the
 * authoring engine. Shared by the runtime journeys and the export install proof.
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";

import type { BoundProjectChange, SourceChangeV1 } from "@karst/authoring/project-session";
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import {
  createProjectActivityBus,
  type ProjectActivityBus,
  type ProjectActivityEventV1,
} from "../src/activity.js";
import { createProjectAgentCompositionMaterial } from "../src/agent-composition.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { localProjectDeployment } from "../src/local-deployment.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { readStarter, starterOpeningText } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
import { createProjectService, type RunningProjectService } from "../src/project-service.js";
import {
  createProjectRuntimeOpening,
  type ProjectRuntimeDependencies,
  type ProjectRuntimeState,
} from "../src/runtime.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  testRuntimeAuthority,
} from "./project-dependencies-fixture.js";

/** The starter every fixture opens: a file-pages project whose home page is `HOME_PAGE_PATH`. */
const STARTER = readStarter("empty", CHECKOUT_STARTERS);

/** The starter's routing, which every fixture configures. */
export const HISTORY_SOURCED_ROUTING = STARTER.routing;

/** The page the starter serves at `/`. */
export const HOME_PAGE_PATH = "src/routes/index.tsx";

/** A home page showing `label`, which `submitSource` writes at `HOME_PAGE_PATH`. */
export const HOME_PAGE = (label: string) =>
  `export default function Home() {\n  return <main>${label}</main>;\n}\n`;

/** An `apply_patch` patch that replaces the whole text of `path`, `before`, with `after`. */
export function replaceFilePatch(path: string, before: string, after: string): string {
  const lines = (text: string, mark: string) =>
    text
      .replace(/\n$/u, "")
      .split("\n")
      .map((line) => `${mark}${line}\n`)
      .join("");
  return `*** Begin Patch\n*** Update File: ${path}\n@@\n${lines(before, "-")}${lines(after, "+")}*** End Patch\n`;
}

export type HistorySourcedFixture = Awaited<ReturnType<typeof historySourcedFixture>>;

/** A temporary history-sourced project root; the caller removes `root`. */
export async function historySourcedFixture(options: {
  readonly opening: boolean;
  /** `data.database.kind`: `KARST_TEST_DATABASE_KIND`, else SQLite, when absent. */
  readonly databaseKind?: "pglite" | "sqlite";
  readonly confirmations?: boolean | { readonly enabled: true; readonly removals: true };
  readonly effectsAnalysis?: false;
  readonly defaultExecutor?:
    | "esm"
    | "interpreter"
    | { readonly client: "esm" | "interpreter"; readonly server: "esm" | "interpreter" };
  readonly auth?: { readonly enabled: true; readonly signup: "open" };
  /** `agent.protocols`: Patch when absent. */
  readonly protocols?: readonly ("patch" | "source-edit")[];
  /** `authoring.nativeFilesystem`: the project folder is the source, edited on disk. */
  readonly nativeFilesystem?: true;
  /** `authoring.previewImpact`: a dry run computes its project impact. */
  readonly previewImpact?: true;
  /** With `nativeFilesystem`, files written over the starter's in the folder before the start. */
  readonly files?: Readonly<Record<string, string>>;
}) {
  const root = await mkdtemp(join(tmpdir(), "karst-history-runtime-"));
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: {
        database: {
          kind: options.databaseKind ?? process.env.KARST_TEST_DATABASE_KIND ?? "sqlite",
        },
      },
      agent: { protocols: options.protocols ?? ["patch"] },
      authoring: {
        nativeFilesystem: options.nativeFilesystem ?? false,
        ...(options.previewImpact === undefined ? {} : { previewImpact: options.previewImpact }),
      },
      routing: HISTORY_SOURCED_ROUTING,
      ...(options.defaultExecutor === undefined
        ? {}
        : { execution: { defaultExecutor: options.defaultExecutor } }),
      ...(options.confirmations === undefined && options.effectsAnalysis === undefined
        ? {}
        : {
            admission: {
              ...(options.confirmations === undefined
                ? {}
                : { confirmations: options.confirmations }),
              ...(options.effectsAnalysis === undefined
                ? {}
                : { effectsAnalysis: options.effectsAnalysis }),
            },
          }),
      ...(options.auth === undefined ? {} : { auth: options.auth }),
    }),
  );
  if (options.opening) {
    await mkdir(join(root, ".karst"), { recursive: true });
    await writeFile(join(root, ".karst", "opening.json"), starterOpeningText(STARTER));
  }
  const folder =
    options.nativeFilesystem === undefined
      ? {}
      : {
          ...Object.fromEntries(STARTER.files.map((file) => [file.path, file.content])),
          ...options.files,
        };
  for (const [path, text] of Object.entries(folder)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await installTestReleasePackages(root);
  const installed = await installTestDependencies(root);
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  return { root, project, installed, browserPort: await reserveLoopbackPort() };
}

/** Open the project's runtime as `karst start` does; the caller closes `service`. */
export async function startHistorySourcedRuntime(
  selected: HistorySourcedFixture,
  events: ProjectActivityEventV1[] = [],
  deliveryFaults?: ProjectRuntimeDependencies["deliveryFaults"],
  exporter?: ProjectRuntimeDependencies["exporter"],
  activity: ProjectActivityBus = createProjectActivityBus(),
  overrides: Partial<
    Pick<
      ProjectRuntimeDependencies,
      | "serverHostChildEntryPath"
      | "localProcessReadinessTimeoutMs"
      | "helmLaunch"
      | "classifierClient"
      | "deliveryRetryBaseMs"
      | "undetachedAgentGraceMs"
      | "startReported"
      | "dependencyChanges"
    >
  > = {},
): Promise<{ readonly runtime: ProjectRuntimeState; readonly service: RunningProjectService }> {
  const { project, installed, browserPort } = selected;
  // As `karst start` serves it: a project with auth on is served the templates that require it.
  const catalog = createProjectCatalogServing({
    deployment: localProjectDeployment(project.configuration),
  });
  activity.subscribe((event) => {
    events.push(event);
  });
  const createOpening = createProjectRuntimeOpening({
    projectDependencies: installed,
    installedRuntimeAuthority: testRuntimeAuthority(installed),
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs: 120_000,
    browserPort,
    activity,
    ...(deliveryFaults === undefined ? {} : { deliveryFaults }),
    ...(exporter === undefined ? {} : { exporter }),
    ...overrides,
    agentCompositionMaterial: createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: project.configuration,
      configurationPath: project.configurationPath,
      clientEnabled: true,
      servingProjection: catalog.servingProjection,
      guidanceServing: catalog.guidanceServing,
      guidanceFor: catalog.forGuidance,
    }),
  });
  let runtime: ProjectRuntimeState | undefined;
  const service = await createProjectService({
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
  if (runtime === undefined) {
    await service.close();
    throw new Error("fixture did not open its project runtime");
  }
  return { runtime, service };
}

export async function waitForServed(runtime: ProjectRuntimeState, seq: number) {
  await expect
    .poll(async () => (await runtime.status()).delivery, {
      timeout: 60_000,
      interval: 100,
    })
    .toMatchObject({ kind: "served", acceptedHead: { seq } });
}

/**
 * A folder project's accepted revision `seq` is installed in its folder and acknowledged. Serving
 * does not wait for the folder: the installation settles on its own, and an editor that writes
 * before it edits the content the installation replaces.
 */
export async function waitForSourceSynchronized(runtime: ProjectRuntimeState, seq: number) {
  await expect
    .poll(async () => (await runtime.status()).sourceSynchronization, {
      timeout: 60_000,
      interval: 100,
    })
    .toMatchObject({ kind: "synchronized", acceptedHead: { seq } });
}

/** Replace the source unit at `path` with `text` and create `created`, as one authoring change. */
export async function submitSource(
  runtime: ProjectRuntimeState,
  path: string,
  text: string,
  label: string,
  created: readonly { readonly path: string; readonly text: string }[] = [],
) {
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  const snapshot = runtime.session.acceptedSnapshot();
  const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const prior = loaded.material.source.files.find((file) => file.path === path);
  if (prior === undefined) throw new Error(`accepted source has no ${path}`);
  const change: BoundProjectChange = Object.freeze({
    kind: "source-change",
    version: 1,
    basis: snapshot,
    changes: Object.freeze([
      Object.freeze({
        operation: "replace-source-unit" as const,
        path: prior.path,
        expectedContentHash: await sourceContentHash(prior.bytes),
        source: new TextEncoder().encode(text),
      }),
      ...created.map((unit) =>
        Object.freeze({
          operation: "create-source-unit" as const,
          path: unit.path,
          source: new TextEncoder().encode(unit.text),
        }),
      ),
    ]) as SourceChangeV1["changes"],
  });
  return runtime.session.useAuthoring(({ engine }) =>
    engine.run({
      toolName: "patch.apply",
      transport: "mcp",
      invocationId: hashCanonicalId("ati1_b3:", new TextEncoder().encode(label)),
      requestBytes: new TextEncoder().encode(label),
      plan: async () => ({ kind: "changes", changes: change.changes as never }),
    }),
  );
}
