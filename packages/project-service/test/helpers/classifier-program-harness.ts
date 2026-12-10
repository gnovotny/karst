// The classifier tests' program harness and scripted classifier: a program service over the
// memory store with injected accepted history and dependency ports, the standard source coordinator,
// the program adapter and the tool host, and a classifier client whose fetch answers by script.
// Real: the shipped library tables, schema specialization, expression enumeration, the NF executor and
// program assembly.
import { expect } from "vitest";

import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { ownHelmClassifierRecordV1, ownHelmClassifierTraceV1 } from "@karst/chat/protocol";
import { createSourceTargetToolSurfaceV1 } from "@karst/authoring-surface/source-target-tools";

import { createProjectCatalogServing } from "../../src/catalog-serving.js";
import {
  createClassifierClient,
  CLASSIFIER_CONFIGURATION,
  type ClassifierConfiguration,
} from "@karst/classifier/client";
import type { ClassifierConversation } from "@karst/classifier/conversation";
import {
  createClassifierController,
  type ClassifierControllerOptions,
} from "@karst/classifier/controller";
import { classifierHost, programClassifierCatalog } from "./classifier-catalog.js";
import {
  CLASSIFIER_RECORD_MAX_BYTES,
  type ClassifierTurnInput,
  type ClassifierTurnOutcome,
} from "@karst/classifier/turn";
import type { LibraryTemplateRecordV1 } from "../../src/library-templates.js";
import { programMaterialCodecV1, type ProgramHostAuthority } from "../../src/program-assembly.js";
import { createProgramService, type ProgramServicePorts } from "../../src/program-service.js";
import { MemoryProgramStore, type ProjectInstanceId } from "../../src/program-store.js";
import { createProgramSourceTargetAdapterV1 } from "../../src/program-source-target.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../src/session-catalog-values.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
} from "../../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../../src/source-target-tool-host.js";
import { permissiveProgramIdsForTest } from "../permissive-ids.js";
import { apiKeySelection } from "./api-key-selection.js";
import { templateProgramDependencies } from "./template-program-dependencies.js";

export const UTF8 = new TextEncoder();
export const SELECTOR = Object.freeze({
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
}) as AcceptedProjectRevisionSelectorV2;
export const APP: Readonly<Record<string, string>> = {
  "src/schema.ts": `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  priority: { type: "number" },
});
export const Tasks = collection("tasks", {
  label: { type: "text", required: true },
  done: { type: "boolean" },
});
`,
  "src/banner-template.tsx": `import { hole } from "karst/templates";
/** A one-line banner. */
export function Banner() {
  return <p class="banner">{hole<string>("text", { doc: "The banner text." })}</p>;
}
`,
};
export const PROGRAM = "demo";
export const MAIN = `karst-programs/${PROGRAM}/main.tsx`;
export const MAIN_SOURCE =
  "export default function Main() {\n  return <main><h1>Projects</h1></main>;\n}\n";
export const HOST: ProgramHostAuthority = Object.freeze({
  clientLibraryId: `b3:${"c".repeat(32)}`,
  clientEcosystem: new Map([
    ["karst/catalog", `b3:${"d".repeat(32)}`],
    ["karst/catalog/logic", `b3:${"6".repeat(32)}`],
    ["@solidjs/router", `b3:${"e".repeat(32)}`],
    ["karst/reactive-data", `b3:${"f".repeat(32)}`],
  ]),
  serverModules: Object.freeze({
    "karst-server-env/karst/db":
      "export const find = 1; export const findById = 1; export const create = 1; export const update = 1; export const remove = 1;\n",
  }),
});
// A new project's client packages (`cli/src/create-templates.ts`): the catalog views load through Router queries.
export const CLIENT_PACKAGES: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/router",
  "karst/catalog",
  "karst/reactive-data",
]);
export const CLASSIFIER_TEST_TEMPLATE_EXPORTS = new Set([
  "RecordList",
  "CreateRecordAction",
  "RemoveRecordAction",
  "SetFieldAction",
]);
export const target = { kind: "program" as const, programId: PROGRAM };
/** The module a jsx-placed template instance is written to beside MAIN: `<kebab root name>.tsx`. */
export const instanceModule = (kebab: string): string => `karst-programs/${PROGRAM}/${kebab}.tsx`;
export const SESSION = "session-1";

export type Wrap = (adapter: SourceTargetAdapterV1) => SourceTargetAdapterV1;

export async function harness(
  options: {
    readonly create?: boolean;
    readonly wrap?: Wrap;
    readonly extra?: { path: string; source: string };
    /** Library templates offered; defaults to `CLASSIFIER_TEST_TEMPLATE_EXPORTS`. */
    readonly exports?: Iterable<string>;
    /** The accepted `src/schema.ts`; defaults to APP's. */
    readonly schema?: string;
  } = {},
) {
  const { serverInterpreterEnvironmentModulePath } = await import("@karst/app-host/publication");
  const host: ProgramHostAuthority = {
    ...HOST,
    serverModules: {
      [serverInterpreterEnvironmentModulePath("karst/db")]: Object.values(HOST.serverModules)[0]!,
      [serverInterpreterEnvironmentModulePath("karst/auth")]: "export const currentUser = 1;\n",
      // Every server image publishes the catalog helpers' bridge.
      [serverInterpreterEnvironmentModulePath("karst/catalog/logic")]:
        "export const filterBarWhere = 1;\n",
    },
  };
  const store = new MemoryProgramStore({
    projectId: "local-app:classifier-controller" as ProjectInstanceId,
    material: programMaterialCodecV1(),
  });
  const files = Object.entries({
    ...APP,
    ...(options.schema === undefined ? {} : { "src/schema.ts": options.schema }),
  }).map(([path, source]) => ({ path, kind: "module" as const, bytes: UTF8.encode(source) }));
  const exports = new Set(options.exports ?? CLASSIFIER_TEST_TEMPLATE_EXPORTS);
  const history = {
    readCatalogRecords: () => new Map(),
    accepted: () => ({ ...SELECTOR }) as unknown as AcceptedProjectRevisionV3,
    loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
      ({
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: { source: { revision: 1, files } },
        work: {},
      }) as never,
  } satisfies ProgramServicePorts["history"];
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store,
    history,
    dependencies: async () => templateProgramDependencies(CLIENT_PACKAGES),
    hostAuthority: async () => host,
    templates: {
      library: libraryTemplateRecords().filter((row) =>
        exports.has(row.export),
      ) as readonly LibraryTemplateRecordV1[],
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
  });
  const created =
    options.create === false
      ? undefined
      : await service.create({
          programId: PROGRAM,
          files: [
            { path: MAIN, source: MAIN_SOURCE },
            ...(options.extra === undefined ? [] : [options.extra]),
          ],
        });
  if (created !== undefined && created.kind !== "saved") throw new Error(JSON.stringify(created));
  const real = createProgramSourceTargetAdapterV1({ programId: PROGRAM, service, history });
  const adapter = options.wrap?.(real) ?? real;
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  const sourceHost = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
  const surface = createSourceTargetToolSurfaceV1({ host: sourceHost });
  let invocation = 0;
  async function call(name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
    const result = (await surface.call(
      name,
      { target, ...args },
      {
        revision: 1,
        transport: "mcp",
        invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "f")}`,
        attachment: { revision: 1, client: "pi", key: SESSION },
      },
    )) as { structuredContent: Record<string, any> };
    return result.structuredContent;
  }
  const revisions = async () => (await service.history(PROGRAM))?.length ?? 0;
  /** A head module's source; throws when the head has no module at `path`. */
  const headAt = async (path: string) =>
    (await service.open(PROGRAM))!.head.material.modules.find((module) => module.path === path)!
      .source;
  const draftAt = async (path: string) =>
    (await coordinator.observe(SESSION, "draft")).files.find((file) => file.path === path)?.source;
  const headMain = () => headAt(MAIN);
  const draftMain = () => draftAt(MAIN);
  return {
    service,
    coordinator,
    host: sourceHost,
    call,
    revisions,
    headAt,
    draftAt,
    headMain,
    draftMain,
  };
}

// ---------------------------------------------------------------------------------------------
// Scripted classifier

type Criteria = Readonly<Record<string, string | null>>;
interface Asked {
  readonly type: "choice" | "noul";
  readonly instructions: string;
  readonly criteria?: Criteria;
}
export interface Rule {
  /** Matches the question's instructions. */
  readonly q: RegExp;
  /** The option whose criterion matches (or this exact key), or for a Noul true/false. */
  readonly pick?: RegExp | string | boolean;
  /** Two options at 0.4 / 0.35 (the rest share 0.25): a tie among three or more options. */
  readonly tie?: readonly [RegExp, RegExp];
  /** Exact probabilities by option (the rest share what is left); for a Noul, `yes`. */
  readonly probabilities?: readonly (readonly [RegExp | string, number])[];
}
export interface Script {
  readonly kind?: string;
  /** `nothing`, `unlisted` or the span text. */
  readonly leftover?: string;
  /** Labels of the constructions asked for, e.g. "RecordList for projects". */
  readonly members?: readonly string[];
  readonly rules?: readonly Rule[];
  /**
   * Review answers per round (`state.review_round`): the unsatisfied span (`leftover`, or
   * `unlisted`) and the next step (a construction criterion, or `unsupported`). Unlisted rounds
   * answer "nothing" to both.
   */
  readonly review?: readonly { readonly leftover?: string; readonly next?: RegExp | string }[];
}

function keyFor(criteria: Criteria, pick: RegExp | string): string {
  if (typeof pick === "string" && Object.hasOwn(criteria, pick)) return pick;
  const found = Object.entries(criteria).find(([key, criterion]) =>
    typeof pick === "string" ? criterion === pick : pick.test(criterion ?? key),
  );
  if (found === undefined)
    throw new Error(`no option ${String(pick)} in ${JSON.stringify(criteria)}`);
  return found[0];
}

function choiceAnswer(criteria: Criteria, probabilities: Record<string, number>) {
  const keys = Object.keys(criteria);
  const given = Object.values(probabilities).reduce((sum, value) => sum + value, 0);
  const rest = keys.filter((key) => !Object.hasOwn(probabilities, key));
  const all = Object.fromEntries(
    keys.map((key) => [
      key,
      probabilities[key] ?? (rest.length === 0 ? 0 : (1 - given) / rest.length),
    ]),
  );
  const choice = Object.entries(all).sort((left, right) => right[1] - left[1])[0]![0];
  return { type: "choice", choice, confidence: all[choice], probabilities: all };
}

function answer(script: Script, question: Asked, state?: Record<string, unknown>) {
  if (question.type === "noul") {
    // The label ends at its description's " (" or, without one, at the "?" the instructions continue after.
    const member = /building block: (.+?)(?: \(|\?)/u.exec(question.instructions)?.[1] ?? "";
    const rule = script.rules?.find((row) => row.q.test(question.instructions));
    const yes = rule?.probabilities?.find(([key]) => key === "yes")?.[1];
    if (yes !== undefined) return { type: "noul", noul: yes };
    const wanted =
      rule !== undefined ? rule.pick === true : (script.members ?? []).includes(member);
    return { type: "noul", noul: wanted ? 0.95 : 0.03 };
  }
  const criteria = question.criteria!;
  const round =
    typeof state?.review_round === "number" ? script.review?.[state.review_round - 1] : undefined;
  if (
    round !== undefined &&
    question.instructions.startsWith("Which part of the latest request does the built result")
  ) {
    return choiceAnswer(criteria, {
      [round.leftover === undefined
        ? "none"
        : round.leftover === "unlisted"
          ? "unlisted"
          : keyFor(criteria, round.leftover)]: 0.9,
    });
  }
  if (
    round !== undefined &&
    question.instructions.startsWith("What should be built or changed next")
  ) {
    return choiceAnswer(criteria, {
      [round.next === undefined ? "none" : keyFor(criteria, round.next)]: 0.9,
    });
  }
  // The typed reply's answer question quotes the pending question, which a slot rule would match.
  const own = question.instructions.replace(
    /^(If the latest message answers the pending_question )\(".*"\)/u,
    "$1",
  );
  const rule = script.rules?.find((row) => row.q.test(own));
  if (rule?.probabilities !== undefined) {
    return choiceAnswer(
      criteria,
      Object.fromEntries(
        rule.probabilities.map(([pick, probability]) => [keyFor(criteria, pick), probability]),
      ),
    );
  }
  if (rule?.tie !== undefined) {
    return choiceAnswer(criteria, {
      [keyFor(criteria, rule.tie[0])]: 0.4,
      [keyFor(criteria, rule.tie[1])]: 0.35,
    });
  }
  let key: string;
  if (rule?.pick !== undefined && typeof rule.pick !== "boolean") key = keyFor(criteria, rule.pick);
  else if (question.instructions === "What is the latest message doing?")
    key = script.kind ?? "new";
  else if (question.instructions.includes("building_blocks can do")) {
    const leftover = script.leftover ?? "nothing";
    key = leftover === "nothing" || leftover === "unlisted" ? leftover : keyFor(criteria, leftover);
  } else if (Object.hasOwn(criteria, "keep")) key = "keep";
  else if (Object.hasOwn(criteria, "none")) key = "none";
  else key = Object.keys(criteria)[0]!;
  return choiceAnswer(criteria, { [key]: 0.9 });
}

export interface Sent {
  readonly purpose?: string;
  readonly state: Record<string, unknown>;
  readonly questions: Record<string, Asked>;
}

export function scriptedClassifier(
  script: Script | ((state: Record<string, unknown>) => Script),
  configuration: ClassifierConfiguration = CLASSIFIER_CONFIGURATION,
  status = 200,
) {
  const requests: Sent[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string) as Sent;
    requests.push(body);
    if (status !== 200) return new Response("{}", { status });
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, question]) => [
        id,
        answer(typeof script === "function" ? script(body.state) : script, question, body.state),
      ]),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 10, output_tokens: 1 },
      }),
      { status: 200 },
    );
  }) as typeof globalThis.fetch;
  return {
    requests,
    client: createClassifierClient({
      selection: apiKeySelection("test-key"),
      fetch,
      egressAvailable: true,
      configuration,
    }),
  };
}

export type Harness = Awaited<ReturnType<typeof harness>>;

export function controllerFor(
  h: Pick<Harness, "host" | "service">,
  classifier: ReturnType<typeof scriptedClassifier>,
  extra: Partial<ClassifierControllerOptions> = {},
) {
  return createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    client: classifier.client,
    host: () => classifierHost(h.host),
    catalog: programClassifierCatalog(() => h.service),
    spellCheck: async () => false,
    ...extra,
  });
}

/** The outcome as the host records it (`runClassifierTurn`): it must pass the record contract and size bound. */
export function recorded(outcome: ClassifierTurnOutcome) {
  const details = ownHelmClassifierRecordV1({
    format: 3,
    startedAt: 0,
    turnId: "classifier_1",
    mode: "chat",
    route: "classifier-only",
    request: "r",
    outcome: {
      next: outcome.next.kind,
      summary: outcome.summary,
      ...(outcome.next.kind === "refused" ? { diagnostic: outcome.next.diagnostic } : {}),
    },
    ...(outcome.pending === undefined ? {} : { pending: outcome.pending }),
    trace: outcome.trace,
  });
  expect(Buffer.byteLength(JSON.stringify(details))).toBeLessThan(CLASSIFIER_RECORD_MAX_BYTES);
  // The trace meets the panel's contract and never carries the key or a header.
  ownHelmClassifierTraceV1(details.trace);
  expect(JSON.stringify(details)).not.toMatch(/test-key|apiKey|authorization|bearer/iu);
  return details;
}

const EMPTY: ClassifierConversation = { entries: [], omitted: 0 };
export function turn(
  message: string,
  extra: Partial<ClassifierTurnInput> = {},
): ClassifierTurnInput {
  return {
    mode: "chat",
    route: "classifier-only",
    target,
    sessionId: SESSION,
    message,
    conversation: EMPTY,
    pending: null,
    signal: new AbortController().signal,
    ...extra,
  };
}
