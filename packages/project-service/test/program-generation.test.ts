/** Run lifecycle over the real standard source coordinator and durable generation store. */
import { withOpenQuestions } from "./helpers/open-questions";
import { resolveResultType } from "@karst/nf-transform";
import {
  conversationQuestionAsk,
  createProgramQuestions,
  type ProgramQuestionResult,
} from "../src/program-questions.js";
import { encodeOperationResult } from "@karst/server-operation";
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";
import { createSourceTargetToolSurfaceV1 } from "@karst/authoring-surface/source-target-tools";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import { programMountContextMessage } from "../src/program-mount-context.js";
import {
  PROGRAM_GENERATION_APP_RUN_CAP,
  createProgramGeneration,
  type ProgramClassifierTurnV1,
  type ProgramGeneration,
} from "../src/program-generation.js";
import { programChildRequestOver } from "./helpers/program-child.js";
import type { HelmCommandRequestV1, HelmCommandResponseV1 } from "@karst/chat/protocol";
import {
  FsProgramGenerationStore,
  programGenerationDirectory,
  ProgramGenerationStoreError,
} from "../src/program-generation-store.js";
import { createProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import { FsProgramStore, programStoreDirectory } from "../src/program-store.js";
import { programMaterialCodecV1 } from "../src/program-assembly.js";
import { ownProgramId } from "@karst/authoring-surface/program-id";
import { type ProgramRevisionId } from "../src/program-records.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { createProgramSourceTargetAdapterV1 } from "../src/program-source-target.js";
import {
  PROGRAM_GENERATION_CANNOT_ASK,
  PROGRAM_GENERATION_MAY_ASK,
  type ClassifierRunReply,
  type ClassifierTurnStep,
} from "@karst/classifier/turn";
import {
  createClassifierDraftOnlyModes,
  withClassifierDraftOnly,
  type ClassifierDraftOnlyModes,
} from "@karst/classifier/draft-only";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import {
  createSourceTargetToolHostV1,
  type SourceTargetOwnerV1,
} from "../src/source-target-tool-host.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
/** A clock that moves only on `advance`; `pending` counts its armed timers. */
function manualClock() {
  let now = 0;
  const timers = new Set<{ readonly at: number; readonly run: () => void }>();
  return {
    now: () => now,
    schedule(delayMs: number, run: () => void) {
      const timer = { at: now + delayMs, run };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    pending: () => timers.size,
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers].sort((left, right) => left.at - right.at)) {
        if (timer.at > now || !timers.has(timer)) continue;
        timers.delete(timer);
        timer.run();
      }
    },
  };
}
const source = (label: string) =>
  `export default function Main() { return <p title="${label}">Program</p>; }\n`;
const broken =
  'import { Missing } from "../../src/app";\nexport default function Main() { return <Missing />; }\n';
async function lane(
  options: {
    readonly admitUserScope?: boolean;
    /** The program grace's clock and length; absent, the system clock and 10 minutes. */
    readonly programGrace?: {
      readonly clock: ReturnType<typeof manualClock>;
      readonly ms: number;
    };
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "karst-standard-generation-"));
  const project = { root, karstDirectory: join(root, ".karst") };
  await mkdir(join(project.karstDirectory, "state"), { recursive: true });
  const lease = await acquireProjectMutationLease(project);
  cleanup.push(async () => {
    await lease.close();
    await rm(root, { recursive: true, force: true });
  });
  const selector = {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
  };
  const history: ProgramServicePorts["history"] = {
    readCatalogRecords: () => new Map(),
    accepted: () => selector as never,
    loadAcceptedRevision: async (at) =>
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
        material: {
          source: {
            revision: 1,
            files: [
              {
                path: "src/app.tsx",
                kind: "module",
                bytes: new TextEncoder().encode("export function App() { return <main />; }\n"),
              },
            ],
          },
        },
        work: {},
      }) as never,
  };
  const store = new FsProgramStore(project, lease, {
    projectId: "local-app:runs" as never,
    material: programMaterialCodecV1(),
    admitUserScope: options.admitUserScope === true,
  });
  let suffix = 0;
  /**
   * One service process's ID registry, lifetimes and generation store over the lane's durable
   * state (the program store and the generation directory); `restart` makes the next one.
   */
  const serviceProcess = () => {
    const lifetimes = createProgramLifetimes({
      durable: store,
      marked: (id) => ids.ephemeral(id),
      ...(options.programGrace === undefined
        ? {}
        : { clock: options.programGrace.clock, programGraceMs: options.programGrace.ms }),
    });
    // Heads through the service, as production reads them: a live ephemeral program's is in memory.
    const generation: FsProgramGenerationStore = new FsProgramGenerationStore(project, lease, {
      programHead: async (id) => (await service.open(id))?.head.revisionId ?? null,
      createCheck: (id) => ids.runRefusal(id),
    });
    const ids = createProgramIds({
      lifetimes,
      durable: store,
      generation,
      mintSuffix: () => `s${String(++suffix)}`,
    });
    const service = createProgramService({
      history,
      store,
      ids,
      dependencies: async () => ({ dependsOn: () => false }),
    });
    /** The runner of this process, notified of run-tagged questions as the runtime wires it. */
    const runQuestions = { changed: (_runId: string) => undefined as void };
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async (id) =>
          (await service.open(id)) !== null || lifetimes.has(ownProgramId(id)),
        ownerOf: (id) => ids.ownerOf(ownProgramId(id)),
        lower: resolveResultType,
        isEphemeral: (id) => lifetimes.has(ownProgramId(id)),
        endEphemeral: (id) => lifetimes.end(ownProgramId(id), "released"),
        // `heldQuestion` asks from the conversation that created the form.
        creatingConversation: async () => "held-session",
        runQuestionsChanged: (runId) => runQuestions.changed(runId),
      }),
    );
    lifetimes.subscribe((change) => questions.programEnded(change.programId));
    cleanup.push(async () => {
      questions.close();
    });
    return { service, generation, ids, lifetimes, questions, runQuestions };
  };
  /** Writes the store as saving an ephemeral program does: exempt from the create check. */
  const saving = createProgramService({
    history,
    store,
    ids: permissiveProgramIdsForTest,
    dependencies: async () => ({ dependsOn: () => false }),
  });
  const { service, generation, ids, lifetimes, questions, runQuestions } = serviceProcess();
  const owners = new Map<string, SourceTargetOwnerV1>();
  const owner = (id: string) => {
    let current = owners.get(id);
    if (current !== undefined) return current;
    const target = { kind: "program" as const, programId: id };
    const adapter = createProgramSourceTargetAdapterV1({ programId: id, service, history });
    current = {
      adapter,
      coordinator: createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      }),
    };
    owners.set(id, current);
    return current;
  };
  return {
    project,
    lease,
    store,
    service,
    generation,
    ids,
    lifetimes,
    questions,
    runQuestions,
    owner,
    saving,
    restart: serviceProcess,
  };
}
type Lane = Awaited<ReturnType<typeof lane>>;
async function heldQuestion(l: Lane, args: Record<string, unknown>, toolCallId = "held-tool") {
  let stop: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    stop = l.questions.subscribe((change) => {
      if (change.action.type === "question-opened" && change.question.toolCallId === toolCallId) {
        stop();
        resolve();
      }
    });
  });
  const held = l.questions.ask(args, { sessionId: "held-session", toolCallId });
  await opened;
  return { held };
}
type ClassifierInput = ProgramClassifierTurnV1 & { readonly signal: AbortSignal };
type ClassifierWait = (
  waiting: { readonly runId: string; readonly turnId: string },
  signal: AbortSignal,
) => Promise<ClassifierRunReply | null>;
/** The harness's child of one program; the request the runner sends reaches it by program id. */
interface FakeChild {
  classifierTurn(input: ClassifierInput): Promise<ClassifierTurnStep>;
  routedCommand(request: HelmCommandRequestV1): Promise<HelmCommandResponseV1>;
  abortTurn(): Promise<void>;
  turnsIdle(): Promise<void>;
}
/**
 * `mutate` reads the conversation's draft first, as a model does, which refreshes its retained
 * basis; `observe: false` writes without reading, at the basis the conversation last retained.
 */
interface Turn {
  readonly programId: string;
  readonly aborted: Promise<void>;
  mutate(text: string, observe?: boolean): Promise<SourceTargetResultV1>;
  accept(): Promise<SourceTargetResultV1>;
  /**
   * `await_program` in the program's conversation (`held-session`) through the runtime's ask gate; the
   * turn's abort aborts the call, as Pi's abort does.
   */
  ask(args: Record<string, unknown>): Promise<ProgramQuestionResult>;
}
async function harness(
  l: Lane,
  plan: (turn: Turn) => Promise<void>,
  options: {
    turnDeadlineMs?: number;
    /** The turn deadline's clock; absent, the system clock. */
    clock?: ReturnType<typeof manualClock>;
    repairRunCap?: number;
    appRunCap?: number;
    unavailable?: boolean;
    generation?: FsProgramGenerationStore;
    /** Another service process over the lane's state (`lane().restart()`). */
    process?: ReturnType<Lane["restart"]>;
    /**
     * The child's classifier turn on the project route; default route `pi`. A `handoff` (draft-only
     * unless `draftOnly: false`) is sent through `routedCommand` as the child does, unless the turn was
     * aborted first (then it is cancelled).
     */
    classifier?: (
      turn: Turn,
      input: ClassifierInput,
    ) => Promise<
      | Exclude<ClassifierTurnStep, { kind: "handoff" }>
      | { kind: "handoff"; prompt: string; draftOnly?: boolean }
    >;
    prompts?: string[];
    /** Every program-child launch's arguments: the launch compiles the child's system prompt. */
    launches?: unknown[][];
    /** The child's draft-only modes: a handoff holds its conversation's until the turn ends. */
    draftOnly?: ClassifierDraftOnlyModes;
    /** The run's agent-writer hold: each hold, release, classifier turn and prompt in order. */
    writer?: { readonly events: string[]; readonly refuse?: boolean };
    /** The child's wait on a run's classifier question (`awaitClassifierReply`); absent, it throws. */
    awaitClassifier?: ClassifierWait;
    /** Called when the runner releases a program's child after its run (the conversation's queue drains then). */
    onRelease?: (programId: string) => void;
    /** The Pi error the turn's settlement reports. */
    piError?: string;
  } = {},
) {
  let runner!: ProgramGeneration;
  let nextId = 0;
  const released: string[] = [];
  const children = new Map<string, FakeChild>();
  const aborted = new Map<string, ReturnType<typeof deferred>>();
  const start = async (programId: string): Promise<FakeChild> => {
    const target = { kind: "program" as const, programId };
    const own = l.owner(programId);
    const plain = createSourceTargetToolHostV1({ owner: () => own });
    const host =
      options.draftOnly === undefined ? plain : withClassifierDraftOnly(plain, options.draftOnly);
    // The program conversation's surface: an omitted target is its program at the retained basis.
    const surface = createSourceTargetToolSurfaceV1({
      host,
      protocols: ["source-edit"],
      scope: { defaultTarget: target, projectTarget: true, admit: async () => undefined },
    });
    const stopped = deferred();
    aborted.set(programId, stopped);
    let done = Promise.resolve();
    const turn: Turn = {
      programId,
      aborted: stopped.promise,
      async mutate(text, observe = true) {
        const context: ToolInvocationContextV1 = {
          revision: 1,
          transport: "mcp",
          invocationId: `ati1_b3:${(++nextId).toString(16).padStart(32, "0")}`,
          attachment: { revision: 1, client: "pi", key: `session-${programId}` },
        };
        const path = `karst-programs/${programId}/Main.tsx`;
        const current = observe
          ? (await own.coordinator.observe(context.attachment!.key!)).files.find(
              (file) => file.path === path,
            )
          : undefined;
        const file =
          current === undefined
            ? { kind: "write", path, source: text }
            : { kind: "replace", path, replacements: [{ oldText: current.source, newText: text }] };
        const runId = runner.runningRunId(programId)!;
        await l.generation.recordSubmission(programId, runId);
        const result = (await surface.call("source_edit", { files: [file] }, context)) as {
          structuredContent: SourceTargetResultV1;
        };
        const value = result.structuredContent;
        await runner.sourceSettled(programId, value);
        return value;
      },
      async accept() {
        const context: ToolInvocationContextV1 = {
          revision: 1,
          transport: "mcp",
          invocationId: `ati1_b3:${(++nextId).toString(16).padStart(32, "0")}`,
          attachment: { revision: 1, client: "pi", key: `session-${programId}` },
        };
        const result = (await surface.call("accept_draft", {}, context)) as {
          structuredContent: SourceTargetResultV1;
        };
        const value = result.structuredContent;
        await runner.sourceSettled(programId, value);
        return value;
      },
      async ask(args) {
        const abort = new AbortController();
        void stopped.promise.then(() => abort.abort());
        const ask = conversationQuestionAsk({
          questions: () => questions,
          conversation: async () => ({
            conversationId: "held-session",
            origin: "app",
            ownerUserId: null,
          }),
          boundProgram: { programId, run: () => runner.activeRun(programId) },
        }).awaitProgram;
        return await ask(args, { toolCallId: `ask-${String(++nextId)}` }, abort.signal);
      },
    };
    const child: FakeChild = {
      abortTurn: async () => {
        stopped.resolve();
      },
      turnsIdle: async () => {
        await done;
        options.writer?.events.push("settled");
      },
      classifierTurn: async (input) => {
        options.writer?.events.push("classifier");
        if (options.classifier === undefined) return { kind: "pi" };
        const step = await options.classifier(turn, input);
        if (step.kind !== "handoff") return step;
        if (input.signal.aborted) return { kind: "cancelled" };
        const draftOnly = step.draftOnly ?? true;
        const modes = draftOnly ? options.draftOnly : undefined;
        modes?.begin(`session-${programId}`, input.requestId);
        const response = await child.routedCommand({
          id: input.requestId,
          command: { type: "prompt", message: step.prompt },
        });
        if (modes !== undefined)
          void done.finally(() => modes.end(`session-${programId}`, input.requestId));
        return { ...step, draftOnly, response };
      },
      routedCommand: async (request) => {
        options.writer?.events.push("prompt");
        if (request.command.type === "prompt") options.prompts?.push(request.command.message);
        done = plan(turn);
        return { id: request.id, ok: true, command: "prompt" };
      },
    };
    children.set(programId, child);
    return child;
  };
  const state = { connection: "idle", contextToken: null } as const;
  const writer = options.writer;
  const request = programChildRequestOver({
    hold: async (programId, ...rest) => {
      options.launches?.push([programId, ...rest]);
      await start(programId);
      return { state };
    },
    release: async (programId) => {
      released.push(programId);
      options.onRelease?.(programId);
    },
    holdWriter: async () => {
      writer?.events.push("hold");
      return {
        refusal:
          writer?.refuse === true
            ? {
                code: "KST_PROJECT_HOST_OPERATION_FAILED",
                message: "project source could not be handed over",
              }
            : null,
        state,
      };
    },
    releaseWriter: async () => {
      writer?.events.push("release");
      return { state };
    },
    classifierTurn: async (programId, turn, signal) => ({
      step: await children.get(programId)!.classifierTurn({ ...turn, signal }),
      state,
    }),
    awaitClassifierReply: async (_programId, waiting, signal) => {
      if (options.awaitClassifier === undefined)
        throw new TypeError("this child has no classifier question to wait on");
      return { reply: await options.awaitClassifier(waiting, signal), state };
    },
    routedCommand: async (programId, command) => ({
      response: await children.get(programId)!.routedCommand(command),
      state,
    }),
    abortTurn: async (programId) => {
      await children.get(programId)!.abortTurn();
      return { state };
    },
    turnsIdle: async (programId) => {
      await children.get(programId)!.turnsIdle();
      return { piError: options.piError ?? null, state };
    },
  });
  const questions = options.process?.questions ?? l.questions;
  (options.process?.runQuestions ?? l.runQuestions).changed = (runId) =>
    runner.runQuestionsChanged(runId);
  runner = createProgramGeneration({
    service: options.process?.service ?? l.service,
    runQuestions: (runId) => questions.runCount(runId),
    generation: options.generation ?? options.process?.generation ?? l.generation,
    ids: options.process?.ids ?? l.ids,
    reference: (programId) => (options.process?.lifetimes ?? l.lifetimes).reference(programId),
    sessions: () => (options.unavailable ? undefined : request),
    ...(options.turnDeadlineMs === undefined ? {} : { turnDeadlineMs: options.turnDeadlineMs }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.repairRunCap === undefined ? {} : { repairRunCap: options.repairRunCap }),
    ...(options.appRunCap === undefined ? {} : { appRunCap: options.appRunCap }),
    mintRunId: () => `run-${++nextId}`,
  });
  cleanup.push(async () => {
    runner.close();
    for (const stop of aborted.values()) stop.resolve();
  });
  return { runner, released, children };
}
const generate = (runner: ProgramGeneration, programId = "demo") =>
  runner.generate({ origin: "application", programId, prompt: "Build the program" });
/** A run message as Pi receives it: the request, then the line saying whether the run may ask. */
const runLine = (message: string, interactive = false) =>
  `${message}\n\n${interactive ? PROGRAM_GENERATION_MAY_ASK : PROGRAM_GENERATION_CANNOT_ASK}`;

describe("application mount context delivery", () => {
  const context = {
    modulePath: "app/Action.tsx",
    moduleSource: "export function Action(props: any) { return <main/>; }",
    propsExpression: "{ order: props.order, onDone: props.close }",
  };
  it("sends the accepted source context in the Pi user message and classifier run instructions; only Pi's message ends with the run's line", async () => {
    const l = await lane();
    const prompts: string[] = [];
    const asked: ClassifierInput[] = [];
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source("context"));
      },
      {
        prompts,
        classifier: async (_turn, input) => {
          asked.push(input);
          return { kind: "pi" };
        },
      },
    );
    await runner.recover();
    expect(
      (
        await runner.generate({
          origin: "application",
          programId: "demo",
          prompt: "Build the order action",
          mountContext: context,
        })
      ).ok,
    ).toBe(true);
    await runner.idle();
    const message = "Build the order action\n\n" + programMountContextMessage(context);
    expect(prompts).toEqual([runLine(message)]);
    expect(asked[0]).toMatchObject({
      prompt: "Build the order action",
      generation: {
        mountContext: context,
        instructions: message,
        runLine: PROGRAM_GENERATION_CANNOT_ASK,
      },
    });
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({ status: "settled" });
  });

  it("launches the program child, which compiles the system prompt, from identical input with and without context", async () => {
    // The child's system prompt is compiled at launch from its program profile; the run reaches
    // the child only as a user message, so equal launch input means equal system prompt bytes.
    const observe = async (mountContext?: typeof context) => {
      const l = await lane();
      const prompts: string[] = [];
      const launches: unknown[][] = [];
      const asked: ClassifierInput[] = [];
      const { runner } = await harness(
        l,
        async (turn) => {
          await turn.mutate(source("context"));
        },
        {
          prompts,
          launches,
          classifier: async (_turn, input) => {
            asked.push(input);
            return { kind: "pi" };
          },
        },
      );
      await runner.recover();
      expect(
        (
          await runner.generate({
            origin: "application",
            programId: "demo",
            prompt: "Build the order action",
            ...(mountContext === undefined ? {} : { mountContext }),
          })
        ).ok,
      ).toBe(true);
      await runner.idle();
      return {
        prompts,
        launches,
        instructions: asked.map((input) => input.generation?.instructions),
      };
    };
    const plain = await observe();
    const withContext = await observe(context);
    expect(withContext.launches).toEqual(plain.launches);
    expect(plain.launches).toEqual([["demo"]]);
    expect(plain.prompts).toEqual([runLine("Build the order action")]);
    expect(withContext.prompts).toEqual([
      runLine(`Build the order action\n\n${programMountContextMessage(context)}`),
    ]);
    expect(plain.instructions.map((instructions) => runLine(instructions!))).toEqual(plain.prompts);
    expect(withContext.instructions.map((instructions) => runLine(instructions!))).toEqual(
      withContext.prompts,
    );
  });
});

describe("standard generation lifecycle", () => {
  it("saves five successors with no browser and keeps running after each confirmed save", async () => {
    const l = await lane();
    const { runner, released } = await harness(l, async (turn) => {
      for (let n = 1; n <= 5; n++) {
        const result = await turn.mutate(source(`v${n}`));
        expect(result.status).toBe("saved");
        expect((await l.generation.open(turn.programId))?.run).toMatchObject({
          status: "running",
          submissions: n,
          settledRevisionId:
            result.savedBasis?.kind === "program" ? result.savedBasis.head : undefined,
        });
      }
    });
    expect((await generate(runner)).ok).toBe(false);
    await runner.recover();
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
    const result = await runner.status({ programId: "demo" });
    expect(result.run).toMatchObject({
      status: "settled",
      submissions: 5,
      settledRevisionId: result.head,
    });
    expect((await l.service.history("demo"))?.length).toBe(5);
    expect(released).toEqual(["demo"]);
  });
  it("excludes a viewer's claim and a run's claim in one table; a freeze holds new run claims", async () => {
    const l = await lane();
    const turn = deferred();
    const { runner } = await harness(l, async () => {
      await turn.promise;
    });
    await runner.recover();
    // A viewer's claim refuses a run busy, and the run starts once the claim ends.
    expect(runner.beginTurn("demo", "viewer-1")).toBeNull();
    expect(runner.beginTurn("demo", "viewer-2")).toBeNull();
    expect(await generate(runner)).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "busy" } },
      },
    });
    runner.endTurn("demo", "viewer-1");
    expect((await generate(runner)).ok).toBe(false);
    runner.endTurn("demo", "viewer-2");
    // While frozen a start waits, so the claimed runs read after the freeze are all there are.
    const thaw = runner.freezeClaims();
    const started = generate(runner);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runner.claimedRuns()).toEqual([]);
    expect(runner.runningRunId("demo")).toBeNull();
    thaw();
    thaw();
    expect((await started).ok).toBe(true);
    expect(runner.claimedRuns()).toEqual(["demo"]);
    // A claimed run refuses a viewer's claim with its id.
    expect(runner.beginTurn("demo", "viewer-3")).toBe("run-1");
    turn.resolve();
    await runner.idle();
    expect(runner.beginTurn("demo", "viewer-3")).toBeNull();
    runner.endTurn("demo", "viewer-3");
  });
  it("refuses a start waiting on a taken restart's freeze, and every later one, at once", async () => {
    const l = await lane();
    const { runner } = await harness(l, async () => undefined);
    await runner.recover();
    runner.freezeClaims();
    const waiting = generate(runner);
    await new Promise((resolve) => setTimeout(resolve, 20));
    runner.endClaims();
    const unavailable = {
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "generation-unavailable" } },
      },
    };
    expect(await waiting).toMatchObject(unavailable);
    expect(await generate(runner)).toMatchObject(unavailable);
    expect(runner.claimedRuns()).toEqual([]);
  });
  it("refuses starts after a joining request's freeze and thaw that follow a taken restart", async () => {
    const l = await lane();
    const { runner } = await harness(l, async () => undefined);
    await runner.recover();
    // The taken request froze and ended claims; a request that passed the `taken` check earlier
    // freezes and thaws as it joins.
    runner.freezeClaims();
    runner.endClaims();
    runner.freezeClaims()();
    expect(await generate(runner)).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "generation-unavailable" } },
      },
    });
  });
  it("stays busy after its save until its turn ends; the next generate then starts", async () => {
    // A save is visible at once, but the run ends with its turn: Pi still validates the tool
    // result and writes its reply. A generate in that tail refuses busy and does not queue.
    const l = await lane();
    const saved = deferred();
    const tail = deferred();
    let turns = 0;
    const { runner } = await harness(l, async (turn) => {
      if (++turns > 1) return;
      expect((await turn.mutate(source("v1"))).status).toBe("saved");
      saved.resolve();
      await tail.promise;
    });
    await runner.recover();
    const first = await generate(runner);
    expect(first.ok).toBe(true);
    await saved.promise;
    expect(await generate(runner)).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "busy" } },
      },
    });
    tail.resolve();
    await runner.idle();
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({ status: "settled" });
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
  });
  it("retains refused source after four attempts and permits the fifth call to repair and save", async () => {
    const l = await lane();
    const { runner } = await harness(l, async (turn) => {
      for (let n = 0; n < 4; n++) {
        const result = await turn.mutate(broken.replaceAll("Missing", `Missing${n}`));
        expect(["refused", "drafted"]).toContain(result.status);
      }
      expect((await l.owner("demo").coordinator.observe("session-demo")).draft.dirty).toBe(true);
      expect((await turn.mutate(source("repaired"))).status).toBe("saved");
    });
    await runner.recover();
    await generate(runner);
    await runner.idle();
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({
      status: "settled",
      submissions: 5,
    });
  });
  it("cancellation retains the latest own save and pending repair draft", async () => {
    const l = await lane();
    const ready = deferred();
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("one"));
      await turn.mutate(source("two"));
      await turn.mutate(broken);
      ready.resolve();
      await turn.aborted;
    });
    await runner.recover();
    const started = await generate(runner);
    if (!started.ok) throw new Error(JSON.stringify(started));
    await ready.promise;
    const savedHead = (await l.service.open("demo"))!.head.revisionId;
    expect(await runner.cancel({ programId: "demo", runId: started.runId })).toMatchObject({
      ok: true,
    });
    await runner.idle();
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({
      status: "settled",
      settledRevisionId: savedHead,
    });
    expect((await l.owner("demo").coordinator.observe("session-demo")).files[0]!.source).toContain(
      "Missing",
    );
  });
  it("does not attribute a competing writer's direct successor to an unsaved running turn", async () => {
    const l = await lane();
    const ready = deferred();
    const { runner } = await harness(l, async (turn) => {
      ready.resolve();
      await turn.aborted;
    });
    await runner.recover();
    await generate(runner);
    await ready.promise;
    const saved = await l.service.create({
      programId: "demo",
      files: [{ path: "karst-programs/demo/Main.tsx", source: source("other") }],
    });
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    await runner.cancel({ programId: "demo" });
    await runner.idle();
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      head: saved.revision.revisionId,
      persistence: "durable",
      settledHead: saved.revision.revisionId,
      savedHead: saved.revision.revisionId,
      run: { status: "cancelled", settledRevisionId: null },
    });
  });
  it("keeps its own save identity when another writer saves later, and refuses an edit at its stale retained basis", async () => {
    const l = await lane();
    let ownHead: ProgramRevisionId | null = null;
    const ready = deferred();
    const resume = deferred();
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("mine"));
      ownHead = (await l.service.open("demo"))!.head.revisionId;
      ready.resolve();
      await resume.promise;
      const stale = await turn.mutate(source("late"), false);
      expect(stale.status).toBe("refused");
      expect(stale.diagnostics.map((row) => row.code)).toContain("KST_CONFIRMATION_STALE");
      await turn.aborted;
    });
    await runner.recover();
    await generate(runner);
    await ready.promise;
    const other = await l.service.update({
      programId: "demo",
      expectedHead: ownHead!,
      files: [{ path: "karst-programs/demo/Main.tsx", source: source("other") }],
    });
    if (other.kind !== "saved") throw new Error(JSON.stringify(other));
    resume.resolve();
    await vi.waitFor(async () =>
      expect((await l.generation.open("demo"))?.run?.submissions).toBe(2),
    );
    await runner.cancel({ programId: "demo" });
    await runner.idle();
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      head: other.revision.revisionId,
      run: { status: "settled", settledRevisionId: ownHead },
    });
  });
  it("aborts an unfinished turn at its configured deadline without claiming a save", async () => {
    const l = await lane();
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.aborted;
      },
      { turnDeadlineMs: 20 },
    );
    await runner.recover();
    await generate(runner);
    await runner.idle();
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({
      status: "failed",
      diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "turn-timeout" }],
    });
  });
  it("holds the agent writer from before the run's classifier turn and prompt until its turn settled", async () => {
    const events: string[] = [];
    const l = await lane();
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source("held"));
      },
      { writer: { events } },
    );
    await runner.recover();
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
    expect(events).toEqual(["hold", "classifier", "prompt", "settled", "release"]);
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({ status: "settled" });
  });
  it("ends a run unsaved without prompting when its writer hold is refused", async () => {
    const events: string[] = [];
    const l = await lane();
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source("never"));
      },
      { writer: { events, refuse: true } },
    );
    await runner.recover();
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
    expect(events).toEqual(["hold"]);
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({
      status: "failed",
      diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "prompt-refused" }],
    });
  });
  it("keeps a conversation link the program create kind minted between the run's record read and its reservation", async () => {
    const l = await lane();
    let minted = false;
    // The run reads the record before preparing its request; the link lands after that read.
    const generation = new Proxy(l.generation, {
      get(target, key) {
        if (key === "open")
          return async (programId: string) => {
            const record = await target.open(programId);
            if (!minted) {
              minted = true;
              await target.linkConversation(programId, { sessionId: "minted-chat" }, undefined, {
                createRecord: true,
              });
            }
            return record;
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source("linked"));
      },
      { generation },
    );
    await runner.recover();
    minted = false;
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
    expect(minted).toBe(true);
    expect(await l.generation.open("demo")).toMatchObject({
      conversation: { sessionId: "minted-chat" },
      run: { status: "settled" },
    });
  });
  it("runs five application generations at once, refuses a sixth and a second run of the same program", async () => {
    const l = await lane();
    const { runner } = await harness(l, async (turn) => {
      await turn.aborted;
    });
    await runner.recover();
    const programs = ["one", "two", "three", "four", "five"];
    expect(PROGRAM_GENERATION_APP_RUN_CAP).toBe(5);
    for (const programId of programs) expect((await generate(runner, programId)).ok).toBe(true);
    expect(await generate(runner, "one")).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "busy" } },
      },
    });
    expect(await generate(runner, "six")).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "project-run-cap" } },
      },
    });
    for (const programId of programs) await runner.cancel({ programId });
    await runner.idle();
  });
});

describe("durable generation recovery", () => {
  it("recovers a recorded own save while interrupting an unproven direct successor without replay", async () => {
    // The earlier service process wrote this state; the runner below is the next process.
    const l = await lane();
    l.ids.recover([]);
    await l.generation.reserve({
      programId: "own",
      runId: "own-run",
      origin: "application",
      requestingBrowserClientId: null,
    });
    const own = await l.service.create({
      programId: "own",
      files: [{ path: "karst-programs/own/Main.tsx", source: source("mine") }],
    });
    if (own.kind !== "saved") throw new Error(JSON.stringify(own));
    await l.generation.recordSave("own", "own-run", own.revision.revisionId);
    const other = await l.service.update({
      programId: "own",
      expectedHead: own.revision.revisionId,
      files: [{ path: "karst-programs/own/Main.tsx", source: source("other") }],
    });
    if (other.kind !== "saved") throw new Error(JSON.stringify(other));
    await l.generation.reserve({
      programId: "unproven",
      runId: "other-run",
      origin: "application",
      requestingBrowserClientId: null,
    });
    await l.service.create({
      programId: "unproven",
      files: [{ path: "karst-programs/unproven/Main.tsx", source: source("competitor") }],
    });
    const { runner, children } = await harness(
      l,
      async () => {
        throw new Error("recovery must not replay a turn");
      },
      { process: l.restart() },
    );
    await runner.recover();
    expect(children.size).toBe(0);
    expect(await runner.status({ programId: "own" })).toMatchObject({
      head: other.revision.revisionId,
      run: { status: "settled", settledRevisionId: own.revision.revisionId },
    });
    expect((await runner.status({ programId: "unproven" })).run).toMatchObject({
      status: "interrupted",
      settledRevisionId: null,
    });
    await expect(runner.recover()).rejects.toThrow("runs once");
  });
  it("reports malformed records without overwriting them or claiming a save", async () => {
    const l = await lane();
    l.ids.recover([]);
    await l.generation.reserve({
      programId: "demo",
      runId: "old",
      origin: "application",
      requestingBrowserClientId: null,
    });
    await writeFile(
      join(programGenerationDirectory(l.project.karstDirectory), "demo.json"),
      "{broken",
    );
    const { runner } = await harness(l, async () => undefined, { process: l.restart() });
    await runner.recover();
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      head: null,
      run: null,
      generationUnavailable: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
    });
    expect(await generate(runner)).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
    });
  });
  it("retains actual save truth when run settlement fails and retries the durable settlement", async () => {
    const l = await lane();
    let failures = 1;
    const flaky = new Proxy(l.generation, {
      get(target, property) {
        if (property === "settle")
          return async (...args: Parameters<typeof target.settle>) => {
            if (failures-- > 0)
              throw new ProgramGenerationStoreError("write-failed", "disk full", {
                programId: args[0],
              });
            return target.settle(...args);
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const { runner } = await harness(
      l,
      async (turn) => {
        expect((await turn.mutate(source("saved"))).status).toBe("saved");
      },
      { generation: flaky },
    );
    await runner.recover();
    await generate(runner);
    await runner.idle();
    const status = await runner.status({ programId: "demo" });
    expect(status.run).toMatchObject({ status: "settled", settledRevisionId: status.head });
  });
});

describe("Classifier routes in generation runs", () => {
  const diagnostic = {
    code: "KST_CLASSIFIER_UNAVAILABLE",
    fault: "user" as const,
    message: "KST_CLASSIFIER_UNAVAILABLE: Classifier unavailable (missing-key)",
    repair: { id: "configure-classifier", params: { reason: "missing-key" } },
  };
  it("asks the project route first for every origin and mode with the user-facing request, and the handoff reaches Pi", async () => {
    const l = await lane();
    const asked: ClassifierInput[] = [];
    const prompts: string[] = [];
    const { runner } = await harness(
      l,
      async (turn) => {
        expect((await turn.mutate(source(`v${prompts.length}`))).status).toBe("saved");
      },
      {
        prompts,
        classifier: async (_turn, input) => {
          asked.push(input);
          return { kind: "handoff", prompt: `packet ${String(asked.length)}` };
        },
      },
    );
    await runner.recover();
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
    expect(
      (await runner.repair({ programId: "demo", origin: "helm-repair", problem: "broken" })).ok,
    ).toBe(true);
    await runner.idle();
    expect((await runner.repair({ programId: "demo", origin: "application" })).ok).toBe(true);
    await runner.idle();
    expect(asked).toHaveLength(3);
    // generate carries the user's prompt; repair carries no prompt (the child finds the original request)
    // and keeps the Pi-facing instructions apart.
    expect(asked[0]).toMatchObject({
      mode: "generation",
      prompt: "Build the program",
      generation: {
        kind: "generate",
        origin: "application",
        instructions: "Build the program",
        runLine: PROGRAM_GENERATION_CANNOT_ASK,
      },
    });
    expect(asked[1]).not.toHaveProperty("prompt");
    expect(asked[1]).toMatchObject({
      generation: {
        kind: "repair",
        origin: "helm-repair",
        problem: "broken",
        instructions: expect.stringContaining("Reported problem: broken"),
        runLine: PROGRAM_GENERATION_CANNOT_ASK,
      },
    });
    expect(asked[1]!.generation.instructions).not.toContain(PROGRAM_GENERATION_CANNOT_ASK);
    expect(asked[2]!.generation).toMatchObject({ kind: "repair", origin: "application" });
    expect(asked[2]!.generation).not.toHaveProperty("problem");
    expect(new Set(asked.map((input) => input.requestId)).size).toBe(3);
    expect(prompts).toEqual(["packet 1", "packet 2", "packet 3"]);
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({
      status: "settled",
      origin: "application",
    });
  });
  it("concludes a done turn on its own save without prompting Pi", async () => {
    const l = await lane();
    const prompts: string[] = [];
    const { runner } = await harness(
      l,
      async () => {
        throw new Error("Pi must not be prompted");
      },
      {
        prompts,
        classifier: async (turn) => {
          expect((await turn.mutate(source("classifier"))).status).toBe("saved");
          return { kind: "done" };
        },
      },
    );
    await runner.recover();
    await generate(runner);
    await runner.idle();
    const status = await runner.status({ programId: "demo" });
    expect(status.run).toMatchObject({ status: "settled", settledRevisionId: status.head });
    expect(prompts).toEqual([]);
  });
  it("ends pending and refused turns unsaved with KST_PROGRAM_GENERATION_UNSAVED the classifier reasons, and a done turn without a save as turn-ended", async () => {
    for (const [step, reason] of [
      [
        { kind: "pending", question: "Which status?", turnId: "classifier_1" },
        "classifier-pending",
      ],
      [{ kind: "refused", diagnostic }, "classifier-refused"],
      [{ kind: "done" }, "turn-ended"],
    ] as const) {
      const l = await lane();
      const prompts: string[] = [];
      const { runner } = await harness(l, async () => undefined, {
        prompts,
        classifier: async () => step,
      });
      await runner.recover();
      await generate(runner);
      await runner.idle();
      const status = await runner.status({ programId: "demo" });
      expect(status).toMatchObject({
        head: null,
        run: {
          status: "failed",
          diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason }],
        },
      });
      expect(prompts).toEqual([]);
    }
    const l = await lane();
    const { runner } = await harness(l, async () => undefined, {
      classifier: async () => ({ kind: "refused", diagnostic }),
    });
    await runner.recover();
    await generate(runner);
    await runner.idle();
    expect((await l.generation.open("demo"))?.run?.diagnostics[0]).toMatchObject({
      detail: expect.stringContaining("KST_CLASSIFIER_UNAVAILABLE"),
    });
  });
  it("a handed-off turn is draft-only: the run saves only through accept_draft", async () => {
    for (const accepts of [false, true]) {
      const l = await lane();
      const statuses: string[] = [];
      const { runner } = await harness(
        l,
        async (turn) => {
          statuses.push(
            (await turn.mutate(source("one"))).status,
            (await turn.mutate(source("two"))).status,
          );
          expect((await l.service.history("demo"))?.length ?? 0).toBe(0);
          if (accepts) statuses.push((await turn.accept()).status);
        },
        {
          draftOnly: createClassifierDraftOnlyModes(),
          classifier: async () => ({ kind: "handoff", prompt: "packet" }),
        },
      );
      await runner.recover();
      await generate(runner);
      await runner.idle();
      const status = await runner.status({ programId: "demo" });
      if (accepts) {
        expect(statuses).toEqual(["drafted", "drafted", "saved"]);
        expect((await l.service.history("demo"))?.length).toBe(1);
        expect(status.run).toMatchObject({ status: "settled", settledRevisionId: status.head });
      } else {
        expect(statuses).toEqual(["drafted", "drafted"]);
        expect(status).toMatchObject({
          head: null,
          run: {
            status: "failed",
            diagnostics: [
              {
                code: "KST_PROGRAM_GENERATION_UNSAVED",
                reason: "turn-ended",
                detail: expect.stringContaining("without a saved accept_draft"),
              },
            ],
          },
        });
        expect(
          (await l.owner("demo").coordinator.observe("session-demo")).files[0]!.source,
        ).toContain("two");
      }
    }
  });
  it("cancel and the deadline reach a running classifier turn; nothing is handed off", async () => {
    const l = await lane();
    const prompts: string[] = [];
    const entered = deferred();
    let signal: AbortSignal | undefined;
    const waitForAbort = async (
      _turn: Turn,
      input: { readonly signal: AbortSignal },
    ): Promise<ClassifierTurnStep> => {
      signal = input.signal;
      entered.resolve();
      await new Promise<void>((resolve) =>
        input.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { kind: "cancelled" };
    };
    const { runner } = await harness(l, async () => undefined, {
      prompts,
      classifier: waitForAbort,
    });
    await runner.recover();
    const started = await generate(runner);
    if (!started.ok) throw new Error(JSON.stringify(started));
    await entered.promise;
    expect(await runner.cancel({ programId: "demo", runId: started.runId })).toMatchObject({
      ok: true,
    });
    await runner.idle();
    expect(signal?.aborted).toBe(true);
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({ status: "cancelled" });
    expect(prompts).toEqual([]);

    const timed = await lane();
    const late: string[] = [];
    const deadline = await harness(timed, async () => undefined, {
      turnDeadlineMs: 20,
      prompts: late,
      classifier: async (_turn, input) => {
        await new Promise<void>((resolve) =>
          input.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return { kind: "handoff", prompt: "too late" };
      },
    });
    await deadline.runner.recover();
    await generate(deadline.runner);
    await deadline.runner.idle();
    expect((await deadline.runner.status({ programId: "demo" })).run).toMatchObject({
      status: "failed",
      diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "turn-timeout" }],
    });
    expect(late).toEqual([]);
  });
});

describe("ephemeral IDs, markers and create checks", () => {
  const saved = <R extends { kind: string }>(result: R) => {
    if (result.kind !== "saved") throw new Error(JSON.stringify(result));
    return result as Extract<R, { kind: "saved" }>;
  };
  const ask = {
    origin: "application",
    prompt: "Which customers churned last month?",
    persistence: "ephemeral",
    name: "req-1",
  } as const;
  const started = (result: Awaited<ReturnType<ProgramGeneration["generate"]>>) => {
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result;
  };
  const ended = (programId: string) => ({
    ok: false,
    programId,
    diagnostic: {
      code: "KST_PROGRAM_ENDED",
      repair: { id: "generate-fresh-program", params: { reason: "restart", programId } },
    },
  });

  it("joins concurrent named creates, continues the same program, and frees it on release", async () => {
    const l = await lane();
    const messages: string[] = [];
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source(`v${messages.length}`));
      },
      { prompts: messages },
    );
    const changes: unknown[] = [];
    l.ids.subscribeNames((change) => changes.push(change));
    await runner.recover();
    const [first, concurrent] = await Promise.all([
      runner.generate(ask),
      runner.generate({ ...ask, prompt: "Joined prompt" }),
    ]);
    const { programId, runId } = started(first);
    // The joiner gets the creator's program and run, marked joined: its own prompt never ran.
    expect(first).not.toHaveProperty("joined");
    expect(concurrent).toEqual({ ...first, joined: true });
    await runner.idle();
    expect(messages.some((message) => message.includes("Joined prompt"))).toBe(false);
    expect(l.ids.resolveName(null, ask.name)).toBe(programId);
    expect((await l.generation.open(programId))?.marker).toEqual({
      persistence: "ephemeral",
      invocation: null,
    });
    const follow = started(await runner.generate({ ...ask, prompt: "Add a chart" }));
    expect(follow.programId).toBe(programId);
    expect(follow.runId).not.toBe(runId);
    await runner.idle();
    expect(await l.service.history(programId)).toHaveLength(2);
    const { held: question } = await heldQuestion(l, { programId, result: "number" });
    expect(l.questions.count(programId)).toBe(1);
    expect(await l.lifetimes.end(programId, "released")).toMatchObject({
      ok: true,
      persistence: "ephemeral",
    });
    expect(await question).toEqual({ status: "cancelled", reason: "program-ended" });
    expect(l.ids.resolveName(null, ask.name)).toBeNull();
    expect(
      await runner.generate({ origin: "application", prompt: "old", programId }),
    ).toMatchObject({ ok: false, diagnostic: { code: "KST_PROGRAM_ENDED" } });
    const fresh = started(await runner.generate(ask));
    await runner.idle();
    expect(fresh.programId).not.toBe(programId);
    expect(changes).toEqual([
      { kind: "bound", name: ask.name, programId, ownerUserId: null },
      { kind: "freed", name: ask.name, programId, ownerUserId: null },
      { kind: "bound", name: ask.name, programId: fresh.programId, ownerUserId: null },
    ]);
  });

  it("starts a continue on an existing name unjoined, so a concurrent continue refuses busy", async () => {
    const l = await lane();
    const messages: string[] = [];
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source(`v${messages.length}`));
      },
      { prompts: messages },
    );
    await runner.recover();
    const { programId } = started(await runner.generate(ask));
    await runner.idle();
    const [first, second] = await Promise.all([
      runner.generate({ ...ask, prompt: "Add a chart" }),
      runner.generate({ ...ask, prompt: "Add a legend" }),
    ]);
    expect(started(first).programId).toBe(programId);
    expect(second).toMatchObject({
      ok: false,
      programId,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "busy" } },
      },
    });
    await runner.idle();
    expect(messages.slice(1)).toEqual([runLine("Add a chart")]);
    expect(await l.service.history(programId)).toHaveLength(2);
  });

  it("saves the name in the same durable pointer, rebuilds it at restart and preserves it on updates", async () => {
    const l = await lane();
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("kept"));
    });
    await runner.recover();
    const { programId } = started(await runner.generate(ask));
    await runner.idle();
    const head = (await l.service.open(programId))!.head.revisionId;
    expect(
      await l.service.saveEphemeral({ programId, expectedHead: head }, async () => undefined),
    ).toMatchObject({ kind: "saved", head });
    expect(l.ids.resolveName(null, ask.name)).toBe(programId);
    expect(await l.store.open(programId)).toMatchObject({
      name: ask.name,
      head: { revisionId: head },
    });
    runner.close();
    const next = l.restart();
    const after = await harness(l, async () => undefined, { process: next });
    await after.runner.recover();
    expect(next.ids.resolveName(null, ask.name)).toBe(programId);
    const continued = started(await after.runner.generate({ ...ask, persistence: "durable" }));
    await after.runner.idle();
    expect(continued.programId).toBe(programId);
    const changed = saved(
      await next.service.update({
        programId,
        expectedHead: head,
        files: [{ path: `karst-programs/${programId}/Main.tsx`, source: source("updated") }],
      }),
    );
    expect(await l.store.open(programId)).toMatchObject({
      name: ask.name,
      head: { revisionId: changed.revision.revisionId },
    });
  });

  it("restart drops held questions for saved and ephemeral forms while retaining the saved program", async () => {
    const l = await lane();
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("form"));
    });
    await runner.recover();
    const durable = started(await runner.generate(ask));
    await runner.idle();
    const head = (await l.service.open(durable.programId))!.head.revisionId;
    await l.service.saveEphemeral(
      { programId: durable.programId, expectedHead: head },
      async () => undefined,
    );
    const ephemeral = started(await runner.generate({ ...ask, name: "other-form" }));
    await runner.idle();
    let delivered = false;
    const held = await Promise.all(
      [durable, ephemeral].map(async ({ programId }, index) => {
        // Dialog: the conversation shows one chat question at a time.
        const { held } = await heldQuestion(
          l,
          { programId, result: "number", placement: "dialog" },
          `held-${index}`,
        );
        return {
          result: held.then(
            () => {
              delivered = true;
            },
            (error) => {
              expect(error.name).toBe("AbortError");
            },
          ),
        };
      }),
    );
    expect(l.questions.open("held-session")).toHaveLength(2);
    l.questions.close();
    runner.close();
    await Promise.all(held.map((row) => row.result));
    const next = l.restart();
    const after = await harness(l, async () => undefined, { process: next });
    await after.runner.recover();
    expect(next.questions.open("held-session")).toEqual([]);
    expect(delivered).toBe(false);
    expect(await next.service.open(durable.programId)).toMatchObject({
      head: { revisionId: head },
    });
    expect(await next.service.open(ephemeral.programId)).toBeNull();
    expect(next.ids.ended(ephemeral.programId)).toMatchObject({
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "restart" } },
    });
  });

  it("drops ephemeral names at restart while the old ID reports KST_PROGRAM_ENDED", async () => {
    const l = await lane();
    const { runner } = await harness(l, async () => undefined);
    await runner.recover();
    const { programId } = started(await runner.generate(ask));
    await runner.idle();
    runner.close();
    const next = l.restart();
    const after = await harness(l, async () => undefined, { process: next });
    await after.runner.recover();
    expect(next.ids.resolveName(null, ask.name)).toBeNull();
    expect(
      await after.runner.generate({ origin: "application", prompt: "old", programId }),
    ).toMatchObject(ended(programId));
    const fresh = started(await after.runner.generate(ask));
    await after.runner.idle();
    expect(fresh.programId).not.toBe(programId);
  });

  it("reset ends an unsaved program and detaches a saved program without losing its source or history", async () => {
    const l = await lane();
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("kept"));
    });
    await runner.recover();
    const unsaved = started(await runner.generate(ask));
    await runner.idle();
    const { held: question } = await heldQuestion(l, {
      programId: unsaved.programId,
      result: "number",
      placement: { name: ask.name },
    });
    expect(l.questions.count(unsaved.programId)).toBe(1);
    expect(await l.ids.resetName(null, ask.name)).toEqual({
      ok: true,
      programId: unsaved.programId,
    });
    expect(await question).toEqual({ status: "cancelled", reason: "program-ended" });
    expect(l.ids.resolveName(null, ask.name)).toBeNull();
    expect(l.ids.ended(unsaved.programId)).toMatchObject({ code: "KST_PROGRAM_ENDED" });
    const durable = started(await runner.generate(ask));
    await runner.idle();
    const head = (await l.service.open(durable.programId))!.head.revisionId;
    expect(
      await l.service.saveEphemeral(
        { programId: durable.programId, expectedHead: head },
        async () => undefined,
      ),
    ).toMatchObject({ kind: "saved" });
    expect(await l.ids.resetName(null, ask.name)).toEqual({
      ok: true,
      programId: durable.programId,
    });
    expect(await l.service.open(durable.programId)).not.toHaveProperty("name");
    expect((await l.service.list()).map((program) => program.programId)).toContain(
      durable.programId,
    );
    expect(await l.service.history(durable.programId)).toHaveLength(1);
    expect(l.ids.resolveName(null, ask.name)).toBeNull();
    const fresh = started(await runner.generate(ask));
    await runner.idle();
    expect(fresh.programId).not.toBe(durable.programId);
    runner.close();
    const next = l.restart();
    const after = await harness(l, async () => undefined, { process: next });
    await after.runner.recover();
    expect(next.ids.resolveName(null, ask.name)).toBeNull();
    expect(await next.service.open(durable.programId)).toMatchObject({
      head: { revisionId: head },
    });
    expect(await next.service.open(durable.programId)).not.toHaveProperty("name");
    expect(
      (await next.service.list()).find((program) => program.programId === durable.programId),
    ).not.toHaveProperty("name");
    const afterRestart = started(await after.runner.generate(ask));
    await after.runner.idle();
    expect(afterRestart.programId).not.toBe(durable.programId);
    expect(next.ids.resolveName(null, ask.name)).toBe(afterRestart.programId);
  });

  it("rejects malformed UTF-8 names and ambiguous addressing before creating a run", async () => {
    const l = await lane();
    const { runner } = await harness(l, async () => undefined);
    await runner.recover();
    for (const name of ["", "é".repeat(65)])
      expect(() => runner.generate({ ...ask, name })).toThrow(TypeError);
    expect(() => runner.generate({ ...ask, programId: "demo" })).toThrow(TypeError);
    const valid = started(await runner.generate({ ...ask, name: "é".repeat(64) }));
    await runner.idle();
    expect(l.ids.resolveName(null, "é".repeat(64))).toBe(valid.programId);
  });

  it("refuses a failed marker write, keeps the name free, and retries with a new ID", async () => {
    const l = await lane();
    let failures = 1;
    const flaky = new Proxy(l.generation, {
      get(target, property) {
        if (property === "reserve")
          return async (...args: Parameters<typeof target.reserve>) => {
            if (args[0].marker !== undefined && failures-- > 0)
              throw new ProgramGenerationStoreError("write-failed", "disk full", {
                programId: args[0].programId,
              });
            return target.reserve(...args);
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const { runner, children } = await harness(l, async () => undefined, { generation: flaky });
    await runner.recover();
    const refused = await runner.generate(ask);
    expect(refused).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
    });
    expect(l.ids.resolveName(null, ask.name)).toBeNull();
    expect(children.size).toBe(0);
    const fresh = started(await runner.generate(ask));
    await runner.idle();
    expect(fresh.programId).not.toBe(refused.programId);
  });

  it("keeps the name when a marker lands unconfirmed, and retries the same program", async () => {
    const l = await lane();
    let uncertain = true;
    const flaky = new Proxy(l.generation, {
      get(target, property) {
        if (property === "reserve")
          return async (...args: Parameters<typeof target.reserve>) => {
            const record = await target.reserve(...args);
            if (uncertain) {
              uncertain = false;
              throw new ProgramGenerationStoreError("write-failed", "unconfirmed", {
                programId: args[0].programId,
              });
            }
            return record;
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const { runner } = await harness(l, async () => undefined, { generation: flaky });
    await runner.recover();
    const refused = await runner.generate(ask);
    expect(refused).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
    });
    expect(l.ids.resolveName(null, ask.name)).toBe(refused.programId);
    expect(started(await runner.generate(ask)).programId).toBe(refused.programId);
    await runner.idle();
  });

  it("an application create whose marker lands unconfirmed counts references: nothing opens it, so its grace ends it", async () => {
    const grace = manualClock();
    const l = await lane({ programGrace: { clock: grace, ms: 1_000 } });
    const flaky = new Proxy(l.generation, {
      get(target, property) {
        if (property === "reserve")
          return async (...args: Parameters<typeof target.reserve>) => {
            await target.reserve(...args);
            throw new ProgramGenerationStoreError("write-failed", "unconfirmed", {
              programId: args[0].programId,
            });
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const { runner } = await harness(l, async () => undefined, { generation: flaky });
    await runner.recover();
    const refused = await runner.generate({ ...ask, requestingBrowserClientId: "pbc1_c" });
    if (refused.ok || refused.programId === null) throw new Error(JSON.stringify(refused));
    expect(l.lifetimes.has(refused.programId)).toBe(true);
    grace.advance(1_000);
    await vi.waitFor(() =>
      expect(l.lifetimes.ended(refused.programId!)).toMatchObject({
        repair: { params: { reason: "closed" } },
      }),
    );
    await runner.idle();
  });

  it("refuses an ID whose generation record does not decode, and every create while the registry is unrecovered", async () => {
    const l = await lane();
    const { runner } = await harness(l, async () => undefined);
    const create = (service: typeof l.service, programId: string) =>
      service.create({
        programId,
        files: [{ path: `karst-programs/${programId}/Main.tsx`, source: source("b") }],
      });
    expect(await create(l.service, "early")).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_GENERATION_REFUSED",
          repair: { params: { reason: "generation-unavailable" } },
        },
      ],
    });
    await runner.recover();
    saved(await create(l.service, "early"));
    await mkdir(programGenerationDirectory(l.project.karstDirectory), { recursive: true });
    await writeFile(
      join(programGenerationDirectory(l.project.karstDirectory), "broken.json"),
      "{broken",
    );
    runner.close();
    const next = l.restart();
    const after = await harness(l, async () => undefined, { process: next });
    await after.runner.recover();
    expect(await create(next.service, "broken")).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE",
          repair: {
            params: { reason: "record-malformed", programId: "broken", file: "broken.json" },
          },
        },
      ],
    });
    expect(
      await after.runner.generate({ origin: "application", prompt: "p", programId: "broken" }),
    ).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
    });
    expect(await l.store.open("broken")).toBeNull();
  });
});

describe("ephemeral settlement in memory", () => {
  const ask = {
    origin: "application",
    prompt: "Which customers churned last month?",
    persistence: "ephemeral",
    name: "req-m",
  } as const;
  const started = (result: Awaited<ReturnType<ProgramGeneration["generate"]>>) => {
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result;
  };
  const headOf = (result: SourceTargetResultV1) => {
    if (
      result.status !== "saved" ||
      result.savedBasis?.kind !== "program" ||
      result.savedBasis.intent !== "update"
    ) {
      throw new Error(JSON.stringify(result));
    }
    return result.savedBasis.head;
  };
  /** Durable program records beside the generation records: none may exist for an unsaved program. */
  const durableRecords = async (l: Lane) =>
    (await readdir(programStoreDirectory(l.project.karstDirectory)))
      .filter((name) => name !== "generation")
      .sort();

  it("settles an application ephemeral generate twice in memory and ends without saving: nothing durable", async () => {
    const l = await lane();
    const heads: string[] = [];
    const observed: unknown[] = [];
    const { runner } = await harness(l, async (turn) => {
      for (const label of ["one", "two"]) {
        const head = headOf(await turn.mutate(source(`${label}-${String(heads.length)}`)));
        heads.push(head);
        observed.push({
          head: (await l.service.open(turn.programId))?.head.revisionId,
          run: (await l.generation.open(turn.programId))?.run,
        });
      }
    });
    await runner.recover();
    const { programId } = started(await runner.generate(ask));
    await runner.idle();
    // Each settlement is the in-memory head and is recorded on the running run.
    expect(observed).toEqual(
      heads.map((head) => ({
        head,
        run: expect.objectContaining({ status: "running", settledRevisionId: head }),
      })),
    );
    expect(l.service.persistence(programId)).toBe("ephemeral");
    expect((await l.service.history(programId))?.map((row) => row.revisionId)).toEqual([
      heads[1],
      heads[0],
    ]);
    // Status reports the settled head beside a null saved head.
    expect(await runner.status({ programId })).toMatchObject({
      head: heads[1],
      persistence: "ephemeral",
      settledHead: heads[1],
      savedHead: null,
      reservation: "fulfilled",
      run: { status: "settled", settledRevisionId: heads[1] },
    });
    expect(await l.store.open(programId)).toBeNull();
    expect(await durableRecords(l)).toEqual([]);
    expect((await l.generation.open(programId))?.marker).toEqual({
      persistence: "ephemeral",
      invocation: null,
    });

    // A durable create naming the live ID refuses with its settled head and writes nothing.
    expect(
      await l.service.create({
        programId,
        files: [{ path: `karst-programs/${programId}/Main.tsx`, source: source("x") }],
      }),
    ).toMatchObject({
      kind: "refused",
      currentHead: heads[1],
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: { params: { reason: "exists", programId, currentHead: heads[1] } },
        },
      ],
    });
    // A follow-up generate by ID runs on the in-memory head.
    const follow = started(
      await runner.generate({ origin: "application", prompt: "Add a chart", programId }),
    );
    await runner.idle();
    expect((await l.generation.open(programId))?.run).toMatchObject({
      runId: follow.runId,
      expectedHead: heads[1],
      status: "settled",
      settledRevisionId: heads[3],
    });
    expect(await l.service.history(programId)).toHaveLength(4);
    expect(await durableRecords(l)).toEqual([]);

    // Release ends it: the chain is unreachable and every reference reports KST_PROGRAM_ENDED.
    expect(await l.lifetimes.end(programId, "released")).toMatchObject({
      ok: true,
      persistence: "ephemeral",
    });
    expect(await l.service.open(programId)).toBeNull();
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "released", programId } },
    };
    expect(
      await l.service.update({
        programId,
        expectedHead: heads[3]! as ProgramRevisionId,
        files: [{ path: `karst-programs/${programId}/Main.tsx`, source: source("after") }],
      }),
    ).toMatchObject({ kind: "refused", diagnostics: [ended] });
    expect(await runner.status({ programId })).toMatchObject({
      head: null,
      persistence: "ephemeral",
      settledHead: null,
      savedHead: null,
      generationUnavailable: ended,
    });
    expect(await durableRecords(l)).toEqual([]);
  });

  it("lets another conversation edit a live ephemeral program in memory; the run's edit at its stale retained basis refuses", async () => {
    const l = await lane();
    const ready = deferred();
    const resume = deferred();
    let own = "";
    let stale: SourceTargetResultV1 | undefined;
    const { runner } = await harness(l, async (turn) => {
      own = headOf(await turn.mutate(source("mine")));
      ready.resolve();
      await resume.promise;
      stale = await turn.mutate(source("late"), false);
    });
    await runner.recover();
    const { programId } = started(await runner.generate(ask));
    await ready.promise;
    // Another conversation reads the settled head and edits it through the same target.
    const path = `karst-programs/${programId}/Main.tsx`;
    const owner = l.owner(programId);
    const current = (await owner.coordinator.observe("session-other")).files.find(
      (file) => file.path === path,
    )!.source;
    const surface = createSourceTargetToolSurfaceV1({
      host: createSourceTargetToolHostV1({ owner: () => owner }),
      protocols: ["source-edit"],
    });
    const context: ToolInvocationContextV1 = {
      revision: 1,
      transport: "mcp",
      invocationId: `ati1_b3:${"f".repeat(32)}`,
      attachment: { revision: 1, client: "pi", key: "session-other" },
    };
    const called = (await surface.call(
      "source_edit",
      {
        target: { kind: "program", programId },
        basis: { kind: "program", intent: "update", head: own },
        files: [
          {
            kind: "replace",
            path,
            replacements: [{ oldText: current, newText: source("theirs") }],
          },
        ],
      },
      context,
    )) as { structuredContent: SourceTargetResultV1 };
    const theirs = headOf(called.structuredContent);
    resume.resolve();
    await runner.idle();
    // The stale-head refusal reports the actual settled head.
    expect(stale).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: { params: { reason: "stale-head", programId, currentHead: theirs } },
        },
      ],
    });
    expect(await runner.status({ programId })).toMatchObject({
      head: theirs,
      run: { status: "settled", settledRevisionId: own },
    });
    expect((await l.service.history(programId))?.map((row) => row.revisionId)).toEqual([
      theirs,
      own,
    ]);
    expect(await durableRecords(l)).toEqual([]);
  });

  it("continues a run across a save of its program, durably afterwards; a create retry names either persistence", async () => {
    const l = await lane();
    const first = deferred();
    const resume = deferred();
    const heads: string[] = [];
    const { runner } = await harness(l, async (turn) => {
      heads.push(headOf(await turn.mutate(source("one"))));
      first.resolve();
      await resume.promise;
      heads.push(headOf(await turn.mutate(source("two"))));
    });
    await runner.recover();
    const { programId, runId } = started(await runner.generate(ask));
    await first.promise;
    // Saved while its run continues: same head, durable from now on.
    expect(
      await l.service.saveEphemeral(
        { programId, expectedHead: heads[0]! as ProgramRevisionId },
        async () => undefined,
      ),
    ).toMatchObject({ kind: "saved", head: heads[0], resumed: false });
    expect(await runner.status({ programId })).toMatchObject({
      head: heads[0],
      persistence: "durable",
      savedHead: heads[0],
      run: { runId, status: "running", settledRevisionId: heads[0] },
    });
    resume.resolve();
    await runner.idle();
    expect(await runner.status({ programId })).toMatchObject({
      head: heads[1],
      persistence: "durable",
      savedHead: heads[1],
      run: { runId, status: "settled", settledRevisionId: heads[1] },
    });
    expect((await l.store.open(programId))?.head.revisionId).toBe(heads[1]);
    expect((await l.store.history(programId))?.map((row) => row.revisionId)).toEqual([
      heads[1],
      heads[0],
    ]);
    // Named continuation uses the saved program's current persistence.
    const continued = started(await runner.generate({ ...ask, persistence: "durable" }));
    await runner.idle();
    expect(continued.programId).toBe(programId);
    expect(continued.runId).not.toBe(runId);
    expect(
      await runner.generate({
        origin: "application",
        prompt: "more",
        programId,
        persistence: "ephemeral",
      }),
    ).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_PERSISTENCE_REFUSED",
        repair: { params: { requested: "ephemeral", actual: "durable" } },
      },
    });
  });

  it("interrupts a run whose recorded settlement was unsaved when the service restarts", async () => {
    const l = await lane();
    const settled = deferred();
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("one"));
      settled.resolve();
      await turn.aborted;
    });
    await runner.recover();
    const { programId, runId } = started(await runner.generate(ask));
    await settled.promise;
    const head = (await l.service.open(programId))!.head.revisionId;
    expect((await l.generation.open(programId))?.run).toMatchObject({
      status: "running",
      settledRevisionId: head,
    });
    runner.close();
    const next = l.restart();
    const after = await harness(
      l,
      async () => {
        throw new Error("an ended program never runs");
      },
      { process: next },
    );
    expect(await after.runner.recover()).toEqual([
      expect.objectContaining({
        programId,
        head: null,
        reservation: "unfulfilled",
        run: expect.objectContaining({
          runId,
          status: "interrupted",
          settledRevisionId: null,
          diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "interrupted" }],
        }),
      }),
    ]);
    expect(await after.runner.status({ programId })).toMatchObject({
      head: null,
      generationUnavailable: {
        code: "KST_PROGRAM_ENDED",
        repair: { params: { reason: "restart", programId } },
      },
    });
    expect(await durableRecords(l)).toEqual([]);
  });
});

// Program end cancels the program's run and records the ended target on it,
// including a run whose start passed its check before the end and wrote after it.
describe("who a program and a run belong to", () => {
  const ADA = "user-ada";
  const BOB = "user-bob";
  const started = (result: Awaited<ReturnType<ProgramGeneration["generate"]>>) => {
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result;
  };
  const ask = { origin: "application", prompt: "Which customers churned?" } as const;

  it("generate creates a user program for a member and a project one for an author", async () => {
    const l = await lane({ admitUserScope: true });
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("v"));
    });
    await runner.recover();
    const member = started(
      await runner.generate({ ...ask, ownerUserId: ADA, startedByUserId: ADA }),
    );
    await runner.idle();
    const author = started(await runner.generate({ ...ask, startedByUserId: BOB }));
    await runner.idle();

    expect(l.ids.ownerOf(member.programId)).toBe(ADA);
    expect((await l.generation.open(member.programId))?.marker).toEqual({
      persistence: "ephemeral",
      invocation: null,
      ownerUserId: ADA,
    });
    expect(await l.service.open(member.programId)).toMatchObject({
      scope: "user",
      ownerUserId: ADA,
      head: { scope: "user" },
    });
    expect((await l.generation.open(member.programId))?.run?.startedByUserId).toBe(ADA);

    expect(l.ids.ownerOf(author.programId)).toBeNull();
    const shared = await l.service.open(author.programId);
    expect(shared).toMatchObject({ scope: "project", head: { scope: "project" } });
    expect(shared).not.toHaveProperty("ownerUserId");
    expect((await l.generation.open(author.programId))?.marker).not.toHaveProperty("ownerUserId");
    expect((await l.generation.open(author.programId))?.run?.startedByUserId).toBe(BOB);
  });

  it("mints an owned program only from a name; an ID's request never names an owner", async () => {
    const l = await lane({ admitUserScope: true });
    let turns = 0;
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source(`v${String((turns += 1))}`));
    });
    await runner.recover();
    await expect(
      (async () =>
        runner.generate({
          ...ask,
          programId: "named",
          persistence: "durable",
          ownerUserId: ADA,
        }))(),
    ).rejects.toThrow(TypeError);
    expect(l.ids.ownerOf("named")).toBeNull();

    // The same request from an author is a project program, with no marker to write.
    started(await runner.generate({ ...ask, programId: "shared", persistence: "durable" }));
    await runner.idle();
    expect(await l.store.open("shared")).toMatchObject({ scope: "project" });
    expect((await l.generation.open("shared"))?.marker).toBeUndefined();
  });

  describe("a member's marker write that faults", () => {
    /** `reserve` throws write-failed once, after landing or not; the read that settles it fails too. */
    const faultingMint = (l: Awaited<ReturnType<typeof lane>>, lands: boolean) =>
      new Proxy(l.generation, {
        get(target, property) {
          if (property === "reserve")
            return async (...args: Parameters<typeof target.reserve>) => {
              const owned = args[0].marker?.ownerUserId !== undefined;
              if (owned && lands) await target.reserve(...args);
              if (owned) {
                vi.spyOn(l.generation, "open").mockRejectedValueOnce(
                  new ProgramGenerationStoreError("read-failed", "unreadable", {
                    programId: args[0].programId,
                  }),
                );
                throw new ProgramGenerationStoreError("write-failed", "unconfirmed", {
                  programId: args[0].programId,
                });
              }
              return target.reserve(...args);
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

    it("keeps the owner when it landed and could not be read back, and across a restart", async () => {
      const l = await lane({ admitUserScope: true });
      const { runner } = await harness(
        l,
        async (turn) => {
          await turn.mutate(source("kept"));
        },
        { generation: faultingMint(l, true) },
      );
      await runner.recover();
      const refused = await runner.generate({ ...ask, ownerUserId: ADA });
      expect(refused).toMatchObject({
        ok: false,
        diagnostic: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
      });
      const programId = refused.programId!;
      expect(l.ids.ownerOf(programId)).toBe(ADA);
      // The reservation stands with no run driving it: nothing can land as the project's meanwhile.
      expect(
        await runner.generate({ prompt: ask.prompt, origin: ask.origin, programId }),
      ).toMatchObject({
        ok: false,
        programId,
        diagnostic: { repair: { params: { reason: "busy" } } },
      });
      expect(l.ids.ownerOf(programId)).toBe(ADA);
      runner.close();

      const next = l.restart();
      const after = await harness(l, async () => undefined, { process: next });
      await after.runner.recover();
      expect(next.ids.ownerOf(programId)).toBe(ADA);
      expect(next.ids.ephemeral(programId)).toBe(true);
    });

    it("refuses a later request when it never landed: the owner has nothing to continue", async () => {
      const l = await lane({ admitUserScope: true });
      const { runner, children } = await harness(l, async () => undefined, {
        generation: faultingMint(l, false),
      });
      await runner.recover();
      const refused = await runner.generate({ ...ask, ownerUserId: ADA });
      const programId = refused.programId!;
      expect(l.ids.ownerOf(programId)).toBe(ADA);
      expect(
        await runner.generate({ prompt: ask.prompt, origin: ask.origin, programId }),
      ).toMatchObject({ ok: false, programId, diagnostic: { code: "KST_PROGRAM_HEAD_CONFLICT" } });
      expect(children.size).toBe(0);
    });
  });

  it("a restart keeps a saved member program's owner and its name; an update keeps them too", async () => {
    const l = await lane({ admitUserScope: true });
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("kept"));
    });
    await runner.recover();
    const { programId } = started(
      await runner.generate({ ...ask, name: "report", ownerUserId: ADA }),
    );
    await runner.idle();
    const head = (await l.service.open(programId))!.head.revisionId;
    expect(
      await l.service.saveEphemeral({ programId, expectedHead: head }, async () => undefined),
    ).toMatchObject({ kind: "saved", head });
    runner.close();

    const next = l.restart();
    const after = await harness(l, async () => undefined, { process: next });
    await after.runner.recover();
    expect(next.ids.ownerOf(programId)).toBe(ADA);
    expect(next.ids.resolveName(ADA, "report")).toBe(programId);
    expect(next.ids.resolveName(null, "report")).toBeNull();
    const updated = await next.service.update({
      programId,
      expectedHead: head,
      files: [{ path: `karst-programs/${programId}/Main.tsx`, source: source("updated") }],
    });
    expect(updated).toMatchObject({ kind: "saved", revision: { scope: "user" } });
    expect(await l.store.open(programId)).toMatchObject({
      scope: "user",
      ownerUserId: ADA,
      name: "report",
    });
    after.runner.close();
    const again = l.restart();
    const last = await harness(l, async () => undefined, { process: again });
    await last.runner.recover();
    expect(again.ids.ownerOf(programId)).toBe(ADA);
    expect(again.ids.nameFor(programId)).toBe("report");
  });

  it("a member generates on a named mount showing the project's program without touching it", async () => {
    const l = await lane({ admitUserScope: true });
    const prompts: string[] = [];
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source(`v${String(prompts.length)}`));
      },
      { prompts },
    );
    await runner.recover();
    const named = { ...ask, name: "report" };
    const project = started(await runner.generate(named));
    await runner.idle();
    const projectHead = (await l.service.open(project.programId))!.head.revisionId;
    expect(l.ids.resolveMount(ADA, named.name)).toBe(project.programId);

    // The head the member's page shows is the project's: it neither refuses nor continues it.
    const own = started(
      await runner.generate({ ...named, ownerUserId: ADA, expectedHead: projectHead }),
    );
    await runner.idle();
    expect(own.programId).not.toBe(project.programId);
    expect(l.ids.ownerOf(own.programId)).toBe(ADA);
    expect(await l.service.history(project.programId)).toHaveLength(1);
    expect(l.ids.resolveMount(ADA, named.name)).toBe(own.programId);
    expect(l.ids.resolveMount(BOB, named.name)).toBe(project.programId);
    expect(l.ids.resolveMount(null, named.name)).toBe(project.programId);

    // Their next generate continues their own; a head that is not its own refuses.
    expect(
      await runner.generate({ ...named, ownerUserId: ADA, expectedHead: projectHead }),
    ).toMatchObject({
      ok: false,
      programId: own.programId,
      diagnostic: {
        code: "KST_PROGRAM_HEAD_CONFLICT",
        repair: { params: { reason: "stale-head" } },
      },
    });
    const continued = started(await runner.generate({ ...named, ownerUserId: ADA }));
    await runner.idle();
    expect(continued.programId).toBe(own.programId);
    expect(await l.service.history(own.programId)).toHaveLength(2);

    // An author's generate on the same name still continues the project's.
    const author = started(await runner.generate({ ...named, startedByUserId: BOB }));
    await runner.idle();
    expect(author.programId).toBe(project.programId);
    expect(await l.service.history(project.programId)).toHaveLength(2);
    expect(await l.service.history(own.programId)).toHaveLength(2);

    // A member's reset frees only their own; the project's shows on their mount again.
    expect(await l.ids.resetName(BOB, named.name)).toEqual({ ok: true, programId: null });
    expect(l.ids.resolveName(null, named.name)).toBe(project.programId);
    expect(await l.ids.resetName(ADA, named.name)).toEqual({ ok: true, programId: own.programId });
    expect(l.ids.resolveMount(ADA, named.name)).toBe(project.programId);
  });

  it("concurrent named creates join only within one owner's name", async () => {
    const l = await lane({ admitUserScope: true });
    const prompts: string[] = [];
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source("v"));
      },
      { prompts },
    );
    await runner.recover();
    const named = { ...ask, name: "report" };
    const [project, ada, adaJoined, bob] = await Promise.all([
      runner.generate(named),
      runner.generate({ ...named, ownerUserId: ADA }),
      runner.generate({ ...named, ownerUserId: ADA, prompt: "Joined prompt" }),
      runner.generate({ ...named, ownerUserId: BOB }),
    ]);
    await runner.idle();
    expect(project).not.toHaveProperty("joined");
    expect(ada).not.toHaveProperty("joined");
    expect(bob).not.toHaveProperty("joined");
    expect(adaJoined).toEqual({ ...ada, joined: true });
    expect(prompts.some((prompt) => prompt.includes("Joined prompt"))).toBe(false);
    const ids = [project, ada, bob].map((result) => started(result).programId);
    expect(new Set(ids).size).toBe(3);
    expect(ids.map((id) => l.ids.ownerOf(id))).toEqual([null, ADA, BOB]);
  });

  it("a retry and a continue record their own caller", async () => {
    const l = await lane();
    let turns = 0;
    const { runner } = await harness(l, async (turn) => {
      if ((turns += 1) > 1) await turn.mutate(source(`v${String(turns)}`));
    });
    await runner.recover();
    const startedBy = async (programId: string) =>
      (await l.generation.open(programId))?.run?.startedByUserId;
    started(await runner.generate({ ...ask, programId: "demo", startedByUserId: ADA }));
    await runner.idle();
    expect(await l.generation.open("demo")).toMatchObject({
      run: { status: "failed", startedByUserId: ADA },
    });
    started(await runner.retry({ programId: "demo", startedByUserId: BOB }));
    await runner.idle();
    expect(await startedBy("demo")).toBe(BOB);
    started(await runner.generate({ ...ask, programId: "demo", startedByUserId: ADA }));
    await runner.idle();
    expect(await startedBy("demo")).toBe(ADA);
    started(await runner.generate({ ...ask, programId: "demo" }));
    await runner.idle();
    expect((await l.generation.open("demo"))?.run).not.toHaveProperty("startedByUserId");
  });

  describe("cancelStartedBy", () => {
    /** Runs that hold their turn until aborted or until `release`. */
    async function holding(l: Lane, clock?: ReturnType<typeof manualClock>) {
      const release = deferred();
      const h = await harness(
        l,
        async (turn) => {
          await Promise.race([turn.aborted, release.promise]);
        },
        clock === undefined ? {} : { clock },
      );
      await h.runner.recover();
      return { ...h, release };
    }

    it("cancels that person's generations on project programs, and no other author's or their own program's", async () => {
      const l = await lane({ admitUserScope: true });
      const { runner, children, release } = await holding(l);
      const adas = started(await runner.generate({ ...ask, startedByUserId: ADA }));
      const bobs = started(await runner.generate({ ...ask, startedByUserId: BOB }));
      const private_ = started(
        await runner.generate({ ...ask, startedByUserId: ADA, ownerUserId: ADA }),
      );
      await vi.waitFor(() => expect(children.size).toBe(3));

      await runner.cancelStartedBy(ADA);
      await vi.waitFor(async () =>
        expect((await l.generation.open(adas.programId))?.run?.status).toBe("cancelled"),
      );
      expect((await l.generation.open(bobs.programId))?.run?.status).toBe("running");
      expect((await l.generation.open(private_.programId))?.run?.status).toBe("running");
      expect(runner.runningRunId(bobs.programId)).toBe(bobs.runId);

      await runner.cancelStartedBy("user-nobody");
      expect(runner.runningRunId(bobs.programId)).toBe(bobs.runId);
      release.resolve();
      await runner.idle();
    });

    it("throws naming a run whose abort failed, and leaves the run asked to cancel", async () => {
      const l = await lane();
      const { runner, children, release } = await holding(l);
      const { programId } = started(await runner.generate({ ...ask, startedByUserId: ADA }));
      await vi.waitFor(() => expect(children.size).toBe(1));
      children.get(programId)!.abortTurn = async () => {
        throw new Error("the child refused");
      };
      await expect(runner.cancelStartedBy(ADA)).rejects.toThrow(
        `generations did not cancel: ${programId}`,
      );
      release.resolve();
      await runner.idle();
      expect((await l.generation.open(programId))?.run?.status).toBe("cancelled");
    });

    it("waits a bounded time for a hung abort; the cancel still stands", async () => {
      const l = await lane();
      const clock = manualClock();
      const { runner, children, release } = await holding(l, clock);
      const { programId } = started(await runner.generate({ ...ask, startedByUserId: ADA }));
      await vi.waitFor(() => expect(children.size).toBe(1));
      const hung = deferred();
      children.get(programId)!.abortTurn = () => hung.promise;
      const cancelled = runner.cancelStartedBy(ADA);
      clock.advance(2_000);
      await cancelled;
      hung.resolve();
      release.resolve();
      await runner.idle();
      expect((await l.generation.open(programId))?.run?.status).toBe("cancelled");
    });
  });
});

describe("ephemeral program end and generation runs", () => {
  const ask = {
    origin: "application",
    prompt: "Which customers churned last month?",
    persistence: "ephemeral",
    name: "req-end",
  } as const;
  /** The runtime's end path for the runner and the service. */
  const endPath = (l: Lane, runner: ProgramGeneration) => {
    l.lifetimes.teardown("generation", (change) =>
      runner.programEnded(change.programId, change.diagnostic),
    );
    l.lifetimes.teardown("service", (change) => {
      l.service.programEnded(change.programId);
    });
  };

  it("Discard cancels the running run with the ended target; later runs on the program refuse KST_PROGRAM_ENDED", async () => {
    const l = await lane();
    const settled = deferred();
    const drained = deferred();
    let aborted = false;
    const { runner } = await harness(l, async (turn) => {
      await turn.mutate(source("one"));
      settled.resolve();
      await turn.aborted;
      aborted = true;
      await drained.promise;
    });
    endPath(l, runner);
    await runner.recover();
    const started = await runner.generate(ask);
    if (!started.ok) throw new Error(JSON.stringify(started));
    const { programId, runId } = started;
    await settled.promise;
    expect((await l.generation.open(programId))?.run?.settledRevisionId).toBe(
      (await l.service.open(programId))!.head.revisionId,
    );

    const result = await l.lifetimes.end(programId, "discarded");
    if (!result.ok || result.persistence !== "ephemeral") throw new Error(JSON.stringify(result));
    expect(await result.teardown).toEqual([]);
    expect(aborted).toBe(true);
    // The run records the ended target: cancelled, with the KST_PROGRAM_ENDED code and the end reason.
    expect((await l.generation.open(programId))?.run).toMatchObject({
      runId,
      status: "cancelled",
      settledRevisionId: null,
      diagnostics: [{ code: "KST_PROGRAM_ENDED", reason: "discarded" }],
    });
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "discarded", programId } },
    };
    expect(
      await runner.generate({ origin: "application", prompt: "More", programId }),
    ).toMatchObject({ ok: false, diagnostic: ended });
    expect(await runner.retry({ programId })).toMatchObject({ ok: false, diagnostic: ended });
    expect(await runner.repair({ programId, origin: "application" })).toMatchObject({
      ok: false,
      diagnostic: ended,
    });
    drained.resolve();
    await runner.idle();
    const fresh = await runner.generate(ask);
    expect(fresh.ok).toBe(true);
    expect(fresh.programId).not.toBe(programId);
    if (fresh.ok) await runner.cancel({ programId: fresh.programId });
    await runner.idle();
    expect(await runner.status({ programId })).toMatchObject({
      head: null,
      persistence: "ephemeral",
      generationUnavailable: ended,
      run: { runId, status: "cancelled" },
    });
  });

  it("a run's live requesting client keeps its program; after the client ends the grace ends it, and a first run asking is cancelled and its question closes", async () => {
    const grace = manualClock();
    const l = await lane({ programGrace: { clock: grace, ms: 1_000 } });
    let answer: ProgramQuestionResult | undefined;
    const { runner } = await harness(l, async (turn) => {
      answer = await turn.ask({ programId: "form", result: "number" });
    });
    endPath(l, runner);
    await runner.recover();
    const made = await l.service.create({
      programId: "form",
      files: [{ path: "karst-programs/form/Main.tsx", source: source("form") }],
    });
    if (made.kind !== "saved") throw new Error(JSON.stringify(made));
    // Tab C asks before its program has any settled revision: nothing has it open.
    const started = await runner.generate({
      ...ask,
      interactive: true,
      requestingBrowserClientId: "pbc1_c",
    });
    if (!started.ok) throw new Error(JSON.stringify(started));
    const { programId, runId } = started;
    await vi.waitFor(() => expect(l.questions.open("held-session")).toHaveLength(1));
    grace.advance(60_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(l.lifetimes.has(programId)).toBe(true);
    // Another client's departure changes nothing; C's starts the grace.
    runner.releaseClient("pbc1_other");
    grace.advance(60_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(l.lifetimes.has(programId)).toBe(true);
    runner.releaseClient("pbc1_c");
    grace.advance(999);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(l.lifetimes.has(programId)).toBe(true);
    grace.advance(1);
    await runner.idle();
    expect(l.lifetimes.ended(programId)).toMatchObject({
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "closed", programId } },
    });
    expect(answer).toMatchObject({ status: "cancelled" });
    expect(l.questions.open("held-session")).toEqual([]);
    expect((await l.generation.open(programId))?.run).toMatchObject({
      runId,
      status: "cancelled",
      diagnostics: [{ code: "KST_PROGRAM_ENDED", reason: "closed" }],
    });
  });

  it("a generate whose client ends while it is in flight holds no reference for it", async () => {
    const grace = manualClock();
    const l = await lane({ programGrace: { clock: grace, ms: 1_000 } });
    const { runner } = await harness(l, async (turn) => {
      await turn.aborted;
    });
    endPath(l, runner);
    await runner.recover();
    // The request waits before it claims its run; its client ends meanwhile.
    const thaw = runner.freezeClaims();
    const pending = runner.generate({ ...ask, requestingBrowserClientId: "pbc1_c" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    runner.releaseClient("pbc1_c");
    thaw();
    const started = await pending;
    if (!started.ok) throw new Error(JSON.stringify(started));
    grace.advance(1_000);
    await vi.waitFor(() =>
      expect(l.lifetimes.ended(started.programId)).toMatchObject({
        repair: { params: { reason: "closed" } },
      }),
    );
    await runner.idle();
  });

  it("a client that joined the run keeps the program after the creator's client ends, until it ends too", async () => {
    const grace = manualClock();
    const l = await lane({ programGrace: { clock: grace, ms: 1_000 } });
    const { runner } = await harness(l, async (turn) => {
      await turn.aborted;
    });
    endPath(l, runner);
    await runner.recover();
    // Tab B joins tab A's create of the same name.
    const [creator, joiner] = await Promise.all([
      runner.generate({ ...ask, requestingBrowserClientId: "pbc1_a" }),
      runner.generate({ ...ask, prompt: "Joined", requestingBrowserClientId: "pbc1_b" }),
    ]);
    if (!creator.ok || !joiner.ok) throw new Error(JSON.stringify([creator, joiner]));
    expect(joiner).toEqual({ ...creator, joined: true });
    const { programId } = creator;
    runner.releaseClient("pbc1_a");
    grace.advance(5_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(l.lifetimes.has(programId)).toBe(true);
    runner.releaseClient("pbc1_b");
    grace.advance(1_000);
    await vi.waitFor(() =>
      expect(l.lifetimes.ended(programId)).toMatchObject({
        repair: { params: { reason: "closed" } },
      }),
    );
    await runner.idle();
  });

  it("a run's reference ends with the run; a run with no requesting client, or of a durable program, holds none", async () => {
    const grace = manualClock();
    const l = await lane({ programGrace: { clock: grace, ms: 1_000 } });
    const settle = deferred();
    const { runner } = await harness(l, async (turn) => {
      // The run of the program that ends is cancelled; the others save.
      if ((await Promise.race([settle.promise.then(() => "settle"), turn.aborted])) === "settle")
        await turn.mutate(source("one"));
    });
    endPath(l, runner);
    await runner.recover();
    const held = await runner.generate({ ...ask, requestingBrowserClientId: "pbc1_c" });
    const unheld = await runner.generate({ ...ask, name: "req-none" });
    const durable = await runner.generate({
      ...ask,
      name: "req-durable",
      persistence: "durable",
      requestingBrowserClientId: "pbc1_c",
    });
    if (!held.ok || !unheld.ok || !durable.ok)
      throw new Error(JSON.stringify([held, unheld, durable]));
    grace.advance(1_000);
    await vi.waitFor(() => expect(l.lifetimes.ended(unheld.programId)).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(l.lifetimes.has(held.programId)).toBe(true);
    // The run settles: its reference goes, and the grace ends the program nothing opened.
    settle.resolve();
    await runner.idle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(l.lifetimes.has(held.programId)).toBe(true);
    grace.advance(1_000);
    await vi.waitFor(() =>
      expect(l.lifetimes.ended(held.programId)).toMatchObject({
        repair: { params: { reason: "closed" } },
      }),
    );
    expect(l.lifetimes.ended(durable.programId)).toBeNull();
    expect(grace.pending()).toBe(0);
  });

  it("records the ended target when the end's settlement write fails, not the run's own conclusion", async () => {
    const l = await lane();
    const settled = deferred();
    let failing = false;
    // The end's settlement fails once; the store recovers before the turn's conclusion writes.
    const flaky = new Proxy(l.generation, {
      get(target, property) {
        if (property === "settle")
          return async (...args: Parameters<typeof target.settle>) => {
            if (failing) {
              failing = false;
              throw new ProgramGenerationStoreError("write-failed", "disk full", {
                programId: args[0],
              });
            }
            return target.settle(...args);
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source("one"));
        settled.resolve();
        await turn.aborted;
      },
      { generation: flaky },
    );
    endPath(l, runner);
    await runner.recover();
    const started = await runner.generate(ask);
    if (!started.ok) throw new Error(JSON.stringify(started));
    const { programId, runId } = started;
    await settled.promise;
    failing = true;
    const result = await l.lifetimes.end(programId, "discarded");
    if (!result.ok || result.persistence !== "ephemeral") throw new Error(JSON.stringify(result));
    // The failed write is the generation step's failure.
    expect((await result.teardown).map((failure) => failure.owner)).toEqual(["generation"]);
    await runner.idle();
    // The run's conclusion settles the ended target, not `saved` from its earlier settlement.
    expect((await l.generation.open(programId))?.run).toMatchObject({
      runId,
      status: "cancelled",
      diagnostics: [{ code: "KST_PROGRAM_ENDED", reason: "discarded" }],
    });
  });

  it("cancels a run whose start passed its check before the end and wrote after it", async () => {
    const l = await lane();
    const prompts: string[] = [];
    // The start's head read is held after it passed (`startRun` holds the program's lock meanwhile).
    let hold: ReturnType<typeof deferred> | undefined;
    const reached = deferred();
    const gated = new FsProgramGenerationStore(l.project, l.lease, {
      programHead: async (id) => {
        const head = (await l.service.open(id))?.head.revisionId ?? null;
        if (hold !== undefined) {
          reached.resolve();
          await hold.promise;
        }
        return head;
      },
      createCheck: (id) => l.ids.runRefusal(id),
    });
    const { runner } = await harness(
      l,
      async (turn) => {
        await turn.mutate(source(`run-${String(prompts.length)}`));
      },
      { generation: gated, prompts },
    );
    endPath(l, runner);
    await runner.recover();
    const first = await runner.generate(ask);
    if (!first.ok) throw new Error(JSON.stringify(first));
    await runner.idle();
    const { programId } = first;
    expect(prompts).toHaveLength(1);

    hold = deferred();
    const second = runner.generate({ origin: "application", prompt: "Add a chart", programId });
    await reached.promise;
    // The program ends while the start is between its check and its write.
    const result = await l.lifetimes.end(programId, "released");
    if (!result.ok || result.persistence !== "ephemeral") throw new Error(JSON.stringify(result));
    hold.resolve();
    const started = await second;
    if (!started.ok) throw new Error(JSON.stringify(started));
    expect(await result.teardown).toEqual([]);
    await runner.idle();
    // The run it wrote is cancelled with the ended target, and its turn never prompted.
    expect((await l.generation.open(programId))?.run).toMatchObject({
      runId: started.runId,
      status: "cancelled",
      diagnostics: [{ code: "KST_PROGRAM_ENDED", reason: "released" }],
    });
    expect(prompts).toHaveLength(1);
  });
});

// A run started with `onAsk` or `interactive` asks through `await_program` in its
// program's conversation; its questions are tagged with the run and stop its deadline clock.
describe("interactive runs", () => {
  const encoded = (value: unknown) => {
    const result = encodeOperationResult(value);
    if (!result.ok) throw new Error("test codec value refused");
    return result.encoded;
  };
  /** A saved form the program's conversation asks with (asking with its own program refuses). */
  const withForm = async (l: Lane) => {
    const made = await l.service.create({
      programId: "form",
      files: [{ path: "karst-programs/form/Main.tsx", source: source("form") }],
    });
    if (made.kind !== "saved") throw new Error(JSON.stringify(made));
  };
  const opened = async (l: Lane) => {
    await vi.waitFor(() => expect(l.questions.open("held-session")).toHaveLength(1));
    return l.questions.open("held-session")[0]!;
  };
  const interactive = (runner: ProgramGeneration, prompt = "A refund form") =>
    runner.generate({ origin: "application", programId: "demo", prompt, interactive: true });
  const refusal = (error: { code: string; repair: { params: { reason: string } } }) =>
    `${error.code} ${error.repair.params.reason}`;

  it("asks with its run id past the deadline, gets the answer, saves and settles; asking is true only while the question is open", async () => {
    const l = await lane();
    const prompts: string[] = [];
    const clock = manualClock();
    let answer: ProgramQuestionResult | undefined;
    const { runner } = await harness(
      l,
      async (turn) => {
        answer = await turn.ask({ programId: "form", result: "number", placement: "dialog" });
        expect((await turn.mutate(source("answered"))).status).toBe("saved");
      },
      { turnDeadlineMs: 300, clock, prompts },
    );
    await runner.recover();
    await withForm(l);
    const started = await interactive(runner);
    if (!started.ok) throw new Error(JSON.stringify(started));
    expect(runner.activeRun("demo")).toEqual({ runId: started.runId, interactive: true });
    const question = await opened(l);
    expect(question).toMatchObject({
      runId: started.runId,
      programId: "form",
      placement: "dialog",
      sessionId: "held-session",
    });
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      asking: true,
      run: { runId: started.runId, status: "running" },
    });
    // Three deadlines pass while the question is open.
    clock.advance(900);
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      asking: true,
      run: { status: "running" },
    });
    expect(l.questions.submit(question.questionId, encoded(40))).toEqual({ ok: true });
    await runner.idle();
    expect(answer).toEqual({ status: "answered", value: 40 });
    const status = await runner.status({ programId: "demo" });
    expect(status).toMatchObject({
      asking: false,
      run: { status: "settled", settledRevisionId: status.head },
    });
    expect(prompts).toEqual([runLine("A refund form", true)]);
  });

  it("a run waiting on its question holds no run-cap slot; it resumes after the answer while the cap is full", async () => {
    const l = await lane();
    let answer: ProgramQuestionResult | undefined;
    const { runner } = await harness(
      l,
      async (turn) => {
        if (turn.programId !== "demo") {
          await turn.aborted;
          return;
        }
        answer = await turn.ask({ programId: "form", result: "number", placement: "dialog" });
        expect((await turn.mutate(source("answered"))).status).toBe("saved");
      },
      { appRunCap: 1 },
    );
    await runner.recover();
    await withForm(l);
    const started = await interactive(runner);
    if (!started.ok) throw new Error(JSON.stringify(started));
    const question = await opened(l);
    // The asking run frees its slot: another program's run starts and then fills the cap.
    expect((await generate(runner, "other")).ok).toBe(true);
    expect(await generate(runner, "third")).toMatchObject({
      ok: false,
      diagnostic: { repair: { params: { reason: "project-run-cap" } } },
    });
    // The answer resumes the waiting run although the cap is full.
    expect(l.questions.submit(question.questionId, encoded(7))).toEqual({ ok: true });
    await vi.waitFor(async () =>
      expect(await runner.status({ programId: "demo" })).toMatchObject({
        run: { status: "settled" },
      }),
    );
    expect(answer).toEqual({ status: "answered", value: 7 });
    await runner.cancel({ programId: "other" });
    await runner.idle();
  });

  it("refuses non-interactive runs KST_QUESTION_REQUEST_INVALID non-interactive and workspace KST_QUESTION_REQUEST_INVALID placement in any run; each run message says whether it may ask", async () => {
    const l = await lane();
    const prompts: string[] = [];
    const refusals: string[] = [];
    const { runner } = await harness(
      l,
      async (turn) => {
        const args = runner.activeRun(turn.programId)!.interactive
          ? { programId: "form", result: "number", placement: "workspace" }
          : { programId: "form", result: "number" };
        refusals.push(await turn.ask(args).then(() => "asked", refusal));
        // The first run ends unsaved, so the retry can run.
        if (prompts.length > 1)
          expect((await turn.mutate(source(`v${String(prompts.length)}`))).status).toBe("saved");
      },
      { prompts },
    );
    await runner.recover();
    await withForm(l);
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
    expect((await runner.retry({ programId: "demo" })).ok).toBe(true);
    await runner.idle();
    expect((await interactive(runner, "Add a chart")).ok).toBe(true);
    await runner.idle();
    expect(
      (await runner.repair({ programId: "demo", origin: "helm-repair", problem: "broken" })).ok,
    ).toBe(true);
    await runner.idle();
    expect(refusals).toEqual([
      "KST_QUESTION_REQUEST_INVALID non-interactive",
      "KST_QUESTION_REQUEST_INVALID non-interactive",
      "KST_QUESTION_REQUEST_INVALID placement",
      "KST_QUESTION_REQUEST_INVALID non-interactive",
    ]);
    expect(prompts[0]).toBe(runLine("Build the program"));
    expect(prompts[1]!.endsWith(`\n\n${PROGRAM_GENERATION_CANNOT_ASK}`)).toBe(true);
    expect(prompts[2]).toBe(runLine("Add a chart", true));
    expect(prompts[3]!.endsWith(`\n\n${PROGRAM_GENERATION_CANNOT_ASK}`)).toBe(true);
    expect(l.questions.open("held-session")).toEqual([]);
  });

  it("stops the deadline clock while a run question is open and resumes it after the answer, in the classifier step and the Pi turn", async () => {
    const l = await lane();
    const answers: ProgramQuestionResult[] = [];
    const ask = async (turn: Turn) => {
      answers.push(await turn.ask({ programId: "form", result: "number" }));
    };
    // The Pi turn never ends by itself: only the resumed clock ends it.
    const clock = manualClock();
    const { runner } = await harness(
      l,
      async (turn) => {
        await ask(turn);
        await turn.aborted;
      },
      {
        turnDeadlineMs: 300,
        clock,
        classifier: async (turn) => {
          await ask(turn);
          return { kind: "pi" };
        },
      },
    );
    await runner.recover();
    await withForm(l);
    expect((await interactive(runner)).ok).toBe(true);
    for (const value of [1, 2]) {
      const question = await opened(l);
      // Paused: three deadlines pass and nothing expires.
      clock.advance(900);
      expect(clock.pending()).toBe(0);
      expect(l.questions.submit(question.questionId, encoded(value))).toEqual({ ok: true });
    }
    // Resumed after the answer: the budget runs out in the Pi turn.
    await vi.waitFor(() => expect(clock.pending()).toBe(1));
    clock.advance(300);
    await runner.idle();
    expect(answers).toEqual([
      { status: "answered", value: 1 },
      { status: "answered", value: 2 },
    ]);
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      asking: false,
      run: {
        status: "failed",
        diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "turn-timeout" }],
      },
    });
  });

  it("handle.cancel during a question resolves it aborted and settles the run cancelled", async () => {
    const l = await lane();
    let answer: ProgramQuestionResult | undefined;
    const { runner } = await harness(l, async (turn) => {
      answer = await turn.ask({ programId: "form", result: "number" });
    });
    await runner.recover();
    await withForm(l);
    const started = await interactive(runner);
    if (!started.ok) throw new Error(JSON.stringify(started));
    await opened(l);
    expect(await runner.cancel({ programId: "demo", runId: started.runId })).toMatchObject({
      ok: true,
    });
    await runner.idle();
    expect(answer).toEqual({ status: "cancelled", reason: "aborted" });
    expect(l.questions.open("held-session")).toEqual([]);
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      asking: false,
      run: { status: "cancelled" },
    });
  });

  it("a joined create carries no interactivity", async () => {
    const l = await lane();
    const prompts: string[] = [];
    const runs: unknown[] = [];
    const { runner } = await harness(
      l,
      async (turn) => {
        runs.push(runner.activeRun(turn.programId));
        await turn.mutate(source("joined"));
      },
      { prompts },
    );
    await runner.recover();
    const named = {
      origin: "application",
      prompt: "Refunds",
      persistence: "ephemeral",
      name: "req-q",
    } as const;
    const [first, joined] = await Promise.all([
      runner.generate(named),
      runner.generate({ ...named, prompt: "Joined", interactive: true }),
    ]);
    if (!first.ok) throw new Error(JSON.stringify(first));
    expect(joined).toEqual({ ...first, joined: true });
    await runner.idle();
    expect(runs).toEqual([{ runId: first.runId, interactive: false }]);
    expect(prompts).toEqual([runLine("Refunds")]);
  });

  it("reports nothing asking after a restart", async () => {
    const l = await lane();
    const { runner } = await harness(l, async (turn) => {
      await turn.ask({ programId: "form", result: "number" }).catch(() => undefined);
      await turn.aborted;
    });
    await runner.recover();
    await withForm(l);
    expect((await interactive(runner)).ok).toBe(true);
    await opened(l);
    expect((await runner.status({ programId: "demo" })).asking).toBe(true);
    l.questions.close();
    runner.close();
    const next = l.restart();
    const after = await harness(l, async () => undefined, { process: next });
    await after.runner.recover();
    expect(next.questions.open("held-session")).toEqual([]);
    expect(await after.runner.status({ programId: "demo" })).toMatchObject({
      asking: false,
      run: { status: "interrupted" },
    });
  });
});

// An interactive run waits on its classifier question and resumes the classifier with the user's
// answer or reply in the same run; the test below settles each of its endings.
describe("Classifier questions in interactive runs", () => {
  const interactive = (runner: ProgramGeneration, prompt = "A task tracker") =>
    runner.generate({ origin: "application", programId: "demo", prompt, interactive: true });
  const asked: Exclude<ClassifierTurnStep, { kind: "handoff" }> = {
    kind: "pending",
    question: "Name the new collection",
    turnId: "classifier_1",
  };
  const answer: ClassifierRunReply = {
    kind: "answer",
    answer: { turnId: "classifier_1", answer: { value: { name: "tasks" } } },
  };

  it("waits on the question past the deadline, resumes the classifier with the answer and saves; asking only while it waits", async () => {
    const l = await lane();
    const inputs: ClassifierInput[] = [];
    const waits: unknown[] = [];
    let deliver!: (reply: ClassifierRunReply) => void;
    const delivered = new Promise<ClassifierRunReply>((resolve) => {
      deliver = resolve;
    });
    // One budget bounds the first classifier step and the resumed turn's mutate and save; it stops
    // only while the question is open, and the wait outlasts three of it.
    const deadlineMs = 300;
    const clock = manualClock();
    const { runner } = await harness(
      l,
      async () => {
        throw new Error("Pi must not be prompted");
      },
      {
        turnDeadlineMs: deadlineMs,
        clock,
        classifier: async (turn, input) => {
          inputs.push(input);
          if (input.reply === undefined) return asked;
          expect((await turn.mutate(source("tasks"))).status).toBe("saved");
          return { kind: "done" };
        },
        awaitClassifier: async (waiting) => {
          waits.push(waiting);
          return delivered;
        },
      },
    );
    await runner.recover();
    const started = await interactive(runner);
    if (!started.ok) throw new Error(JSON.stringify(started));
    await vi.waitFor(() =>
      expect(waits).toEqual([{ runId: started.runId, turnId: "classifier_1" }]),
    );
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      asking: true,
      run: { runId: started.runId, status: "running" },
    });
    // Three deadlines pass while the run waits.
    clock.advance(3 * deadlineMs + 100);
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      asking: true,
      run: { status: "running" },
    });
    deliver(answer);
    await runner.idle();
    const status = await runner.status({ programId: "demo" });
    expect(status).toMatchObject({
      asking: false,
      run: { status: "settled", settledRevisionId: status.head },
    });
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toMatchObject({
      prompt: "A task tracker",
      runId: started.runId,
      generation: { kind: "generate", interactive: true, runLine: PROGRAM_GENERATION_MAY_ASK },
    });
    expect(inputs[1]).toMatchObject({
      reply: answer,
      runId: started.runId,
      generation: { interactive: true },
    });
    expect(inputs[1]).not.toHaveProperty("prompt");
  });

  it("settles each ending: stale refuses classifier-refused with KST_CLASSIFIER_QUESTION_STALE, Cancel and a superseding reply cancel, Reject or no save fails turn-ended", async () => {
    const stale = {
      code: "KST_CLASSIFIER_QUESTION_STALE",
      fault: "user" as const,
      message: "KST_CLASSIFIER_QUESTION_STALE: Classifier question no longer applies (head)",
      repair: { id: "resend-classifier-request", params: { changed: "head" } },
    };
    for (const [ending, expected] of [
      [
        { kind: "refused", diagnostic: stale },
        {
          status: "failed",
          diagnostics: [
            {
              code: "KST_PROGRAM_GENERATION_UNSAVED",
              reason: "classifier-refused",
              detail: expect.stringContaining("KST_CLASSIFIER_QUESTION_STALE"),
            },
          ],
        },
      ],
      [{ kind: "done", dropped: true }, { status: "cancelled" }],
      [{ kind: "superseded" }, { status: "cancelled" }],
      [
        { kind: "done" },
        {
          status: "failed",
          diagnostics: [{ code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "turn-ended" }],
        },
      ],
    ] as const) {
      const l = await lane();
      const prompts: string[] = [];
      let turns = 0;
      const { runner } = await harness(l, async () => undefined, {
        prompts,
        classifier: async () => (++turns === 1 ? asked : ending),
        awaitClassifier: async () => ({ kind: "reply", message: "never mind", origin: "app" }),
      });
      await runner.recover();
      expect((await interactive(runner)).ok).toBe(true);
      await runner.idle();
      expect(await runner.status({ programId: "demo" })).toMatchObject({
        head: null,
        asking: false,
        run: expected,
      });
      expect(turns).toBe(2);
      expect(prompts).toEqual([]);
    }
  });

  it("a superseding reply cancels the run, which releases its writer and active entry before the conversation runs the message", async () => {
    const l = await lane();
    const events: string[] = [];
    let atRelease: Promise<unknown> | undefined;
    const built = await harness(
      l,
      async () => {
        throw new Error("Pi must not be prompted");
      },
      {
        writer: { events },
        classifier: async (_turn, input) =>
          input.reply === undefined ? asked : { kind: "superseded" },
        awaitClassifier: async () => ({
          kind: "reply",
          message: "a chart instead",
          origin: "panel",
        }),
        onRelease: (programId) => {
          // The child drains its host queue here: no run is active, so the message is no KST_PROGRAM_GENERATION_REFUSED.
          events.push(
            `child released, running run: ${built.runner.runningRunId(programId) ?? "none"}`,
          );
          atRelease = built.runner.status({ programId });
        },
      },
    );
    await built.runner.recover();
    expect((await interactive(built.runner)).ok).toBe(true);
    await built.runner.idle();
    expect(events).toEqual([
      "hold",
      "classifier",
      "classifier",
      "release",
      "child released, running run: none",
    ]);
    expect(await atRelease).toMatchObject({ asking: false, run: { status: "cancelled" } });
  });

  it("a cancel while the run waits ends the wait and settles cancelled; a reply that never comes is not timed out", async () => {
    const l = await lane();
    let seen: AbortSignal | undefined;
    const waiting = deferred();
    const clock = manualClock();
    const { runner } = await harness(l, async () => undefined, {
      turnDeadlineMs: 50,
      clock,
      classifier: async () => asked,
      awaitClassifier: async (_waiting, signal) => {
        seen = signal;
        waiting.resolve();
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return null;
      },
    });
    await runner.recover();
    const started = await interactive(runner);
    if (!started.ok) throw new Error(JSON.stringify(started));
    await waiting.promise;
    clock.advance(200);
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      asking: true,
      run: { status: "running" },
    });
    expect(await runner.cancel({ programId: "demo", runId: started.runId })).toMatchObject({
      ok: true,
    });
    await runner.idle();
    expect(seen?.aborted).toBe(true);
    expect(await runner.status({ programId: "demo" })).toMatchObject({
      asking: false,
      run: { status: "cancelled" },
    });
  });

  it("non-interactive, repair and retry runs never wait: a classifier question ends them KST_PROGRAM_GENERATION_UNSAVED classifier-pending", async () => {
    const l = await lane();
    const inputs: ClassifierInput[] = [];
    const waits: unknown[] = [];
    const { runner } = await harness(l, async () => undefined, {
      classifier: async (_turn, input) => {
        inputs.push(input);
        return asked;
      },
      awaitClassifier: async (waiting) => {
        waits.push(waiting);
        return null;
      },
    });
    await runner.recover();
    await l.service.create({
      programId: "demo",
      files: [{ path: "karst-programs/demo/Main.tsx", source: source("demo") }],
    });
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
    expect((await runner.retry({ programId: "demo" })).ok).toBe(true);
    await runner.idle();
    expect((await runner.repair({ programId: "demo", origin: "application" })).ok).toBe(true);
    await runner.idle();
    expect(waits).toEqual([]);
    expect(inputs.map((input) => input.generation.kind)).toEqual(["generate", "retry", "repair"]);
    for (const input of inputs) expect(input.generation).not.toHaveProperty("interactive");
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({
      status: "failed",
      diagnostics: [
        {
          code: "KST_PROGRAM_GENERATION_UNSAVED",
          reason: "classifier-pending",
          detail: "Name the new collection",
        },
      ],
    });
  });
});

describe("the program child request", () => {
  it("ends an unsaved run turn-ended with the Pi error its turn's settlement reports", async () => {
    const l = await lane();
    const { runner } = await harness(l, async () => undefined, { piError: "fake overloaded" });
    await runner.recover();
    expect((await generate(runner)).ok).toBe(true);
    await runner.idle();
    expect((await runner.status({ programId: "demo" })).run).toMatchObject({
      status: "failed",
      diagnostics: [
        { code: "KST_PROGRAM_GENERATION_UNSAVED", reason: "turn-ended", detail: "fake overloaded" },
      ],
    });
  });
});
