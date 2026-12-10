import { readFile } from "node:fs/promises";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  normalizeProjectModules,
  type NormProject,
  type ProjectSource,
  sourceUseRowsV1,
} from "@karst/nf-transform";
import {
  clientInputForRevision,
  emitRevision,
  type EcosystemBundleBuilder,
  type NativeRouterActionEmissionProjectionInput,
} from "@karst/client-compiler/session-compile";
import {
  NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  nativeCallableKeyOf,
  decodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryBytesOf,
} from "@karst/atlas";
import { describe, expect, test } from "vitest";

import { assertNativeRouterActionUsesForRevision } from "../../client-compiler/src/compile/native-action-census";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";
import {
  HANDLER_AUTHORING_PINS,
  handlerAuthoringSources,
  retainedClosureManagedCorrespondenceSources,
} from "./fixtures/solid-handler-authoring";
import {
  admitNativeSolidDataCompileWitness,
  optimisticMappingsOfCompileWitness,
  nativeFactsViewOfCompileWitnessV1,
} from "../src/native-router-query-census";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import {
  deriveNativeRouterTreeFromWitness,
  nativeRouterWitnessOwnerKindV1,
} from "../src/native-router-tree";
import { deriveProject } from "../src/project-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PINS = Object.freeze({ programId: "program-t3c", activationId: "activation-t3c" });

function spanOf(source: string, text: string): { readonly start: number; readonly end: number } {
  const start = source.indexOf(text);
  if (start < 0) throw new Error(`source has no ${JSON.stringify(text)}`);
  return { start, end: start + text.length };
}

let ecosystemBuilder: Promise<EcosystemBundleBuilder> | undefined;

function clientEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  ecosystemBuilder ??= Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]).then(([library, ecosystem]) => Object.assign(async () => ecosystem, { library }));
  return ecosystemBuilder;
}

function compileProject(derived: Awaited<ReturnType<typeof deriveProject>>): NormProject {
  return {
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
  };
}

function printedOffset(source: string, line: number, column: number): number {
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const next = source.indexOf("\n", offset);
    if (next < 0) throw new Error("test marker line is outside source");
    offset = next + 1;
  }
  return offset + column - 1;
}

const CANONICAL_OCCURRENCE_PATH = /^root(?:\.(?:0|[1-9][0-9]*))*$/u;

function nodeAtOccurrence(
  root: NormProject["files"][number]["nf"],
  occurrencePath: string,
): NormProject["files"][number]["nf"] {
  if (!CANONICAL_OCCURRENCE_PATH.test(occurrencePath)) {
    throw new Error(`non-canonical occurrence path: ${occurrencePath}`);
  }
  const indexes =
    occurrencePath === "root" ? [] : occurrencePath.slice("root.".length).split(".").map(Number);
  let node = root;
  for (const index of indexes) node = node.children[index]!;
  return node;
}

function actionFiles(): ProjectSource {
  return [
    {
      path: "app/main.tsx",
      source: [
        'import { action as routerAction, useAction as useRouterAction, useSubmissions } from "@solidjs/router";',
        "export const save = routerAction(async (prefix: string, data: FormData) => prefix + data.toString());",
        "export function App() {",
        "  const invoke = useRouterAction(save);",
        "  const submissions = useSubmissions(save, () => true);",
        '  const bound = save.with("todo");',
        '  invoke("todo", undefined);',
        "  bound(undefined);",
        '  save("todo", undefined);',
        "  save.onSubmit(() => undefined);",
        "  save.onSettled(() => undefined);",
        "  submissions[0]?.clear();",
        "  submissions[0]?.retry();",
        '  return <form method="post" action={save.with("todo")}>',
        '    <button formmethod="post" formaction={save.with("todo")}>save</button>',
        "  </form>;",
        "}",
        "",
      ].join("\n"),
    },
  ];
}

function nativeOptimismFiles(): ProjectSource {
  return [
    {
      path: "app/main.tsx",
      source: [
        'import { action, query } from "@solidjs/router";',
        'import { createOptimistic, createOptimisticStore } from "solid-js";',
        'export async function load(): Promise<string> { "use server"; return "committed"; }',
        'export async function save(value: string): Promise<string> { "use server"; return value; }',
        'export const todos = query(load, "todos");',
        "export const saveTodo = action(save);",
        "export function App() {",
        "  const [optimistic, setOptimistic] = createOptimistic(() => todos());",
        "  const [store, setStore] = createOptimisticStore(",
        "    () => ({ value: todos() }),",
        '    { value: "pending" },',
        "  );",
        "  saveTodo.onSubmit(() => {",
        "    const arbitrary = Math.random();",
        "    return arbitrary > 0.5 ? undefined : undefined;",
        "  });",
        '  return <div data-native-optimism="retained" />;',
        "}",
        "",
      ].join("\n"),
    },
  ];
}

const derivations = new Map<"action" | "optimism", ReturnType<typeof deriveProject>>();

/** The constant `actionFiles()` or `nativeOptimismFiles()` project, derived once per file. */
function derivedOf(fixture: "action" | "optimism"): ReturnType<typeof deriveProject> {
  let derived = derivations.get(fixture);
  if (derived === undefined) {
    derived = deriveProject(fixture === "action" ? actionFiles() : nativeOptimismFiles(), {
      routing: undefined,
      artifactPins: PINS,
    });
    derivations.set(fixture, derived);
  }
  return derived;
}

describe("native Solid data compile witness", () => {
  test("keeps action origins on calls inside a conditional callback, not on its construction", async () => {
    const files = handlerAuthoringSources("d11");
    const source = files.find((file) => file.path === "src/App.tsx")!.source;
    const derived = await deriveProject(files, {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    const calls = witness.actionUses.filter((use) => use.kind === "call");

    expect(
      calls.map((use) => ({
        call: source.slice(use.source.start, use.source.end),
        root: source.slice(use.actionRoot.start, use.actionRoot.end),
        owner: use.lexicalOwner?.name,
        occurrence: use.sourceUse.occurrencePath,
        printed: use.printed.role,
      })),
    ).toEqual([
      {
        call: "discard(id)",
        root: 'action(removeTask, "remove")',
        owner: "mutate",
        occurrence: expect.stringMatching(CANONICAL_OCCURRENCE_PATH),
        printed: "call",
      },
      {
        call: "finish(id)",
        root: 'action(completeTask, "complete")',
        owner: "mutate",
        occurrence: expect.stringMatching(CANONICAL_OCCURRENCE_PATH),
        printed: "call",
      },
    ]);
    expect(new Set(calls.map((use) => use.emissionOccurrenceId)).size).toBe(2);
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-d11-origin-boundary",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: witness.actionEmission,
    });
    expect(
      input.nativeRouterActionEmission?.uses
        .filter((use) => use.kinds.includes("call"))
        .map((use) => use.expectedText),
    ).toEqual(["discard", "finish"]);
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
    expect(
      witness.actionUses.some((use) =>
        source.slice(use.source.start, use.source.end).startsWith("async (id: string"),
      ),
    ).toBe(false);
  });

  test("keeps Promise chaining outside the nested action-call occurrence", async () => {
    const files = handlerAuthoringSources("d11").map((file) =>
      file.path !== "src/App.tsx"
        ? file
        : {
            ...file,
            source: file.source.replace(
              "if (removeRow) await discard(id);",
              "if (removeRow) await discard(id).catch(() => undefined);",
            ),
          },
    );
    const source = files.find((file) => file.path === "src/App.tsx")!.source;
    const witness = (
      await deriveProject(files, { routing: undefined, artifactPins: HANDLER_AUTHORING_PINS })
    ).nativeSolidDataCompileWitness!;

    expect(
      witness.actionUses
        .filter((use) => use.kind === "call")
        .map((use) => source.slice(use.source.start, use.source.end)),
    ).toEqual(["discard(id)", "finish(id)"]);
  });

  test("refuses unsupported member invocation on an exact action invoker", async () => {
    const files: ProjectSource = [
      {
        path: "src/App.tsx",
        source: [
          'import { action, useAction } from "@solidjs/router";',
          'export async function persist(title: string): Promise<string> { "use server"; return title; }',
          "export const save = action(persist);",
          "export function App() {",
          "  const run = useAction(save);",
          '  void run.call(null, "draft");',
          "  return <div />;",
          "}",
          "",
        ].join("\n"),
      },
    ];

    await expect(
      deriveProject(files, { routing: undefined, artifactPins: HANDLER_AUTHORING_PINS }),
    ).rejects.toMatchObject({
      code: "KST_ACTION_TRANSFER_UNSUPPORTED",
      fault: "user",
      params: { reason: "unsupported-transfer" },
    });
  });

  test("refuses a conditional value that can invoke either of two action roots", async () => {
    const files = handlerAuthoringSources("d11").map((file) =>
      file.path !== "src/App.tsx"
        ? file
        : {
            ...file,
            source: file.source.replace(
              `  const mutate = async (id: string, removeRow: boolean) => {
    if (removeRow) await discard(id);
    else await finish(id);
  };`,
              `  const mutate = async (id: string, removeRow: boolean) => {
    const selected = removeRow ? discard : finish;
    await selected(id);
  };`,
            ),
          },
    );

    await expect(
      deriveProject(files, { routing: undefined, artifactPins: HANDLER_AUTHORING_PINS }),
    ).rejects.toMatchObject({
      code: "KST_ACTION_TRANSFER_UNSUPPORTED",
      fault: "user",
      params: { reason: "ambiguous-origin" },
      // The factory form carries one action, so this reason must not suggest it.
      message: expect.stringContaining("Write one handler per action"),
    });
  });

  test.each([
    'const work = flag ? finish("a") : discard("b"); await work;',
    'const work = flag && finish("a") || discard("b"); await work;',
    'const work = (await finish("a")) ?? (await discard("b")); void work;',
    'const work = { first: finish("a"), second: discard("b") }; await work.first; await work.second;',
    'consume(flag ? finish("a") : discard("b"));',
  ])("keeps composed action results separate from invoker values: %s", async (body) => {
    const source = composedActionSource(body);
    const derived = await deriveProject([{ path: "src/App.tsx", source }], {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    const calls = witness.actionUses.filter((use) => use.kind === "call");
    expect(
      calls.map((use) => ({
        call: source.slice(use.source.start, use.source.end),
        root: source.slice(use.actionRoot.start, use.actionRoot.end),
      })),
    ).toEqual([
      { call: 'finish("a")', root: 'action(persist, "complete")' },
      { call: 'discard("b")', root: 'action(persist, "remove")' },
    ]);
    expect(new Set(calls.map((use) => use.emissionOccurrenceId)).size).toBe(2);
    const admitted = await admitNativeSolidDataCompileWitness(witness, compileProject(derived));
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "composed-action-results",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: admitted.actionEmission,
    });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
  });

  function composedActionSource(body: string): string {
    return [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(id: string): Promise<string> { "use server"; return id; }',
      'const complete = action(persist, "complete");',
      'const remove = action(persist, "remove");',
      "function consume(value: unknown) { return value; }",
      "export function App() {",
      "  const finish = useAction(complete); const discard = useAction(remove);",
      "  async function save(flag: boolean) {",
      body,
      "  }",
      "  return <button onClick={() => void save(true)}>Save</button>;",
      "}",
      "",
    ].join("\n");
  }

  test.each([
    'const work = flag ? finish("a") : discard; void work;',
    'consume(flag ? finish("a") : discard);',
    'const work = { first: finish("a"), second: discard }; void work;',
    'const work = flag ? consume(finish) : discard("b"); void work;',
    'const work = flag ? (flag ? finish : discard)("a") : null; void work;',
  ])("still refuses composed values that transfer an invoker: %s", async (body) => {
    await expect(
      deriveProject([{ path: "src/App.tsx", source: composedActionSource(body) }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      }),
    ).rejects.toMatchObject({ code: "KST_ACTION_TRANSFER_UNSUPPORTED", fault: "user" });
  });

  // Derivation plus a cold client emission: ~2 s uncontended, past the 5 s default under load.
  test("admits the exact batch11 conditional-action-result candidate through client emission", async () => {
    // Run3 call2 plus its exact call4 replacement, before the model split the branches.
    const files = await Promise.all(
      ["App.tsx", "schema.tsx", "operations.tsx"].map(async (name) => ({
        path: `src/${name}`,
        source: await readFile(
          new URL(`./fixtures/conditional-action-results/${name}.txt`, import.meta.url),
          "utf8",
        ),
      })),
    );
    const derived = await deriveProject(files, {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const source = files[0]!.source;
    const witness = derived.nativeSolidDataCompileWitness!;
    const calls = witness.actionUses.filter((use) => use.kind === "call");
    expect(calls.map((use) => source.slice(use.source.start, use.source.end))).toContain(
      "runEditTask(current.id, title(), notes(), priority(), dueDate())",
    );
    expect(calls.map((use) => source.slice(use.source.start, use.source.end))).toContain(
      "runAddTask(projectId, title(), notes(), priority(), dueDate())",
    );
    expect(calls).toHaveLength(6);
    const admitted = await admitNativeSolidDataCompileWitness(witness, compileProject(derived));
    const routerTree = deriveNativeRouterTreeFromWitness({
      witness,
      generatedRootEntrySlot: "src/App.tsx#Tracker",
    });
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "batch11-conditional-results",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
        sessionId: "batch11-conditional-results",
        walEpoch: "result-proof",
        seq: 0,
        projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
      nativeRouterTree: routerTree,
      nativeRouterQueries: admitted.queryCensus,
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: admitted.actionEmission,
      nativeSolidDataOperations: assembleNativeSolidDataOperations({
        operationReferences: derived.nativeServerReferences!,
        queryReferences: admitted.serverReferences,
        queryCensus: admitted.queryCensus,
        routerTree,
        routerActions: derived.nativeRouterActions!,
        optimisticMappings: admitted.optimisticMappings,
      }),
    });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
    const emitted = await emitRevision(input, await clientEcosystemBuilder());
    const text = new TextDecoder().decode(emitted.cold.bytes);
    expect(text).toContain(
      "current ? runEditTask(current.id, title(), notes(), priority(), dueDate()) : runAddTask(projectId, title(), notes(), priority(), dueDate())",
    );
  }, 30_000);

  test("transfers one action origin through an exact object factory member", async () => {
    const source = [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(title: string): Promise<boolean> { "use server"; return title.length > 0; }',
      'export const save = action(persist, "save");',
      "function makeSave(context: { run: (title: string) => Promise<boolean> }) {",
      '  return async () => { await context.run("draft"); };',
      "}",
      "export function App() {",
      "  const run = useAction(save);",
      "  const handler = makeSave({ run });",
      "  void handler();",
      "  return <div />;",
      "}",
      "",
    ].join("\n");
    const derived = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    const calls = witness.actionUses.filter((use) => use.kind === "call");

    expect(
      calls.map((use) => ({
        call: source.slice(use.source.start, use.source.end),
        root: source.slice(use.actionRoot.start, use.actionRoot.end),
        owner: use.lexicalOwner?.name,
        occurrence: use.sourceUse.occurrencePath,
        printed: use.printed.role,
      })),
    ).toEqual([
      {
        call: 'context.run("draft")',
        root: 'action(persist, "save")',
        owner: null,
        occurrence: expect.stringMatching(CANONICAL_OCCURRENCE_PATH),
        printed: "call",
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-d12-object-origin",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: witness.actionEmission,
    });
    expect(
      input.nativeRouterActionEmission?.uses.find((use) => use.kinds.includes("call")),
    ).toMatchObject({ expectedText: "context.run" });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
  });

  test("reuses positional action transfer and refuses a mixed ordinary caller", async () => {
    const source = [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(title: string): Promise<boolean> { "use server"; return title.length > 0; }',
      'export const save = action(persist, "save");',
      "function makeSave(run: (title: string) => Promise<boolean>) {",
      '  return async () => { await run("draft"); };',
      "}",
      "async function ordinary(_title: string): Promise<boolean> { return false; }",
      "export function App() {",
      "  const run = useAction(save);",
      "  const managedHandler = makeSave(run);",
      "  const ordinaryHandler = makeSave(ordinary);",
      "  void managedHandler();",
      "  void ordinaryHandler();",
      "  return <div />;",
      "}",
      "",
    ].join("\n");
    const managedSource = source
      .replace("  const ordinaryHandler = makeSave(ordinary);\n", "")
      .replace("  void ordinaryHandler();\n", "");
    const managedWitness = (
      await deriveProject([{ path: "app/main.tsx", source: managedSource }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      })
    ).nativeSolidDataCompileWitness!;
    expect(
      managedWitness.actionUses
        .filter((use) => use.kind === "call")
        .map((use) => managedSource.slice(use.source.start, use.source.end)),
    ).toEqual(['run("draft")']);

    await expect(
      deriveProject([{ path: "app/main.tsx", source }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      }),
    ).rejects.toMatchObject({ code: "KST_ACTION_TRANSFER_UNSUPPORTED", fault: "user" });

    const ordinarySource = source
      .replace("  const run = useAction(save);\n", "")
      .replace("  const managedHandler = makeSave(run);\n", "")
      .replace("  void managedHandler();\n", "");
    const ordinaryWitness = (
      await deriveProject([{ path: "app/main.tsx", source: ordinarySource }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      })
    ).nativeSolidDataCompileWitness!;
    expect(ordinaryWitness.actionUses.filter((use) => use.kind === "call")).toEqual([]);
  });

  test("positional action transfer counts arguments past a factory's `this` parameter", async () => {
    const source = [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(title: string): Promise<boolean> { "use server"; return title.length > 0; }',
      'export const save = action(persist, "save");',
      "function makeSave(this: void, run: (title: string) => Promise<boolean>) {",
      '  return async () => { await run("draft"); };',
      "}",
      "export function App() {",
      "  const run = useAction(save);",
      "  const handler = makeSave(run);",
      "  void handler();",
      "  return <div />;",
      "}",
      "",
    ].join("\n");
    const witness = (
      await deriveProject([{ path: "app/main.tsx", source }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      })
    ).nativeSolidDataCompileWitness!;
    expect(
      witness.actionUses
        .filter((use) => use.kind === "call")
        .map((use) => source.slice(use.source.start, use.source.end)),
    ).toEqual(['run("draft")']);
  });

  test("does not treat a callback argument that captures an invoker as the invoker value", async () => {
    const source = [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(title: string): Promise<boolean> { "use server"; return title.length > 0; }',
      'export const save = action(persist, "save");',
      "function keep(callback: () => Promise<boolean>) { return callback; }",
      "export function App() {",
      "  const run = useAction(save);",
      '  const callback = keep(() => run("draft"));',
      "  void callback();",
      "  return <div />;",
      "}",
      "",
    ].join("\n");
    const witness = (
      await deriveProject([{ path: "app/main.tsx", source }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      })
    ).nativeSolidDataCompileWitness!;

    expect(
      witness.actionUses
        .filter((use) => use.kind === "call")
        .map((use) => source.slice(use.source.start, use.source.end)),
    ).toEqual(['run("draft")']);
  });

  test("does not treat an action call result passed to an ordinary function as the invoker", async () => {
    const source = [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(title: string): Promise<boolean> { "use server"; return title.length > 0; }',
      'export const save = action(persist, "save");',
      "function consume(_value: Promise<boolean>): void {}",
      "export function App() {",
      "  const run = useAction(save);",
      '  consume(run("draft"));',
      "  return <div />;",
      "}",
      "",
    ].join("\n");
    const witness = (
      await deriveProject([{ path: "app/main.tsx", source }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      })
    ).nativeSolidDataCompileWitness!;

    expect(
      witness.actionUses
        .filter((use) => use.kind === "call")
        .map((use) => source.slice(use.source.start, use.source.end)),
    ).toEqual(['run("draft")']);
  });

  function delegatedActionSource(body = "await operation(id);", extra = ""): string {
    return [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(id: string): Promise<boolean> { "use server"; return id.length > 0; }',
      'export const complete = action(persist, "complete");',
      'export const remove = action(persist, "remove");',
      "export function App() {",
      "  const finish = useAction(complete);",
      "  const discard = useAction(remove);",
      "  async function ordinary(id: string): Promise<boolean> { return false; }",
      `  async function changeTask(id: string, operation: (id: string) => Promise<boolean>) { ${body} }`,
      extra,
      '  return <div><button onClick={() => void changeTask("a", finish)}>Done</button>',
      '    <button onClick={() => void changeTask("b", discard)}>Remove</button></div>;',
      "}",
      "",
    ].join("\n");
  }

  test("admits the original d77c0a durable todo patch with its shared action helper", async () => {
    // Exact candidate from batch4 session.jsonl tool call 7, before the model's rewrite.
    const files = await Promise.all(
      ["App.tsx", "schema.tsx", "operations.tsx"].map(async (name) => ({
        path: `src/${name}`,
        source: await readFile(
          new URL(`./fixtures/delegated-action-dogfood/${name}.txt`, import.meta.url),
          "utf8",
        ),
      })),
    );
    const derived = await deriveProject(files, {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    const calls = witness.actionUses.filter(
      (use) => use.kind === "call" && use.delegation !== undefined,
    );
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((use) => use.actionRootId)).size).toBe(2);
    const admitted = await admitNativeSolidDataCompileWitness(witness, compileProject(derived));
    const routerTree = deriveNativeRouterTreeFromWitness({
      witness,
      generatedRootEntrySlot: "src/App.tsx#App",
    });
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "dogfood-d77c0a-original",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
        sessionId: "dogfood-d77c0a",
        walEpoch: "helper-proof",
        seq: 0,
        projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterTree: routerTree,
      nativeRouterQueries: admitted.queryCensus,
      nativeRouterActionEmission: admitted.actionEmission,
      nativeSolidDataOperations: assembleNativeSolidDataOperations({
        operationReferences: derived.nativeServerReferences!,
        queryReferences: admitted.serverReferences,
        queryCensus: admitted.queryCensus,
        routerTree,
        routerActions: derived.nativeRouterActions!,
        optimisticMappings: admitted.optimisticMappings,
      }),
    });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
    await expect(emitRevision(input, await clientEcosystemBuilder())).resolves.toMatchObject({
      cold: expect.objectContaining({ bytes: expect.any(Uint8Array) }),
    });
  });

  test("conserves two exact action transfers through one unchanged async helper", async () => {
    const source = delegatedActionSource();
    const derived = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const compile = compileProject(derived);
    const witness = derived.nativeSolidDataCompileWitness!;
    const calls = witness.actionUses.filter((use) => use.kind === "call");
    expect(
      calls.map((use) => ({
        argument: source.slice(use.source.start, use.source.end),
        root: source.slice(use.actionRoot.start, use.actionRoot.end),
        helperCall: source.slice(use.delegation!.call.start, use.delegation!.call.end),
        parameter: use.delegation!.parameterIndex,
      })),
    ).toEqual([
      {
        argument: "finish",
        root: 'action(persist, "complete")',
        helperCall: "operation(id)",
        parameter: 1,
      },
      {
        argument: "discard",
        root: 'action(persist, "remove")',
        helperCall: "operation(id)",
        parameter: 1,
      },
    ]);
    expect(new Set(calls.map((use) => use.actionRootId)).size).toBe(2);
    expect(new Set(calls.map((use) => use.emissionOccurrenceId)).size).toBe(2);
    const targets = witness.actionEmission.uses.filter((use) =>
      use.kinds.includes("delegation-target"),
    );
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ actionUseSiteIds: [], expectedText: "operation" });
    expect(calls.map((use) => use.delegation!.targetEmissionOccurrenceId)).toEqual([
      targets[0]!.emissionOccurrenceId,
      targets[0]!.emissionOccurrenceId,
    ]);
    const admitted = await admitNativeSolidDataCompileWitness(witness, compile);
    expect(admitted.actionUses).toEqual(witness.actionUses);
    const input = clientInputForRevision({
      routing: undefined,
      project: compile,
      projectId: "project-delegated-action",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: admitted.actionEmission,
    });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
    const emitted = await emitRevision(input, await clientEcosystemBuilder());
    const emittedSource = new TextDecoder().decode(emitted.cold.bytes);
    expect(emittedSource).toContain("async function changeTask(id, operation)");
    expect(emittedSource).toContain("await operation(id)");
    expect(emittedSource).toContain('changeTask("a", finish)');
    expect(emittedSource).toContain('changeTask("b", discard)');

    const withoutTarget = {
      ...witness.actionEmission,
      uses: witness.actionEmission.uses.filter((use) => use !== targets[0]),
      occurrenceIds: witness.actionEmission.occurrenceIds.filter(
        (id) => id !== targets[0]!.emissionOccurrenceId,
      ),
    };
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compile,
        projectId: "missing-target",
        nativeRouterActionEmission: withoutTarget,
      }),
    ).toThrow(/delegation targets are missing/u);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compile,
        projectId: "unreferenced-target",
        nativeRouterActionEmission: {
          ...witness.actionEmission,
          uses: witness.actionEmission.uses.map(({ delegationTargetIds: _targets, ...use }) => use),
        },
      }),
    ).toThrow(/delegation targets are missing or unreferenced/u);
    const target = input.nativeRouterActionEmission!.uses.find((use) =>
      use.kinds.includes("delegation-target"),
    )!;
    expect(() =>
      assertNativeRouterActionUsesForRevision({
        ...input,
        declarations: input.declarations.map((declaration) =>
          declaration.def !== target.ownerSlot
            ? declaration
            : {
                ...declaration,
                source: declaration.source.replace("await operation(id)", "await ordinary_(id)"),
              },
        ),
      }),
    ).toThrow(/emitted bytes changed/u);
    const changedHelper = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: source.replace("await operation(id)", 'await operation(id + "changed")'),
        },
      ],
      { routing: undefined, artifactPins: HANDLER_AUTHORING_PINS },
    );
    await expect(
      admitNativeSolidDataCompileWitness(witness, compileProject(changedHelper)),
    ).rejects.toThrow(/compile project identity mismatch/u);
  });

  test.each([
    ["parameter mutation", "operation = ordinary; await operation(id);", ""],
    ["parameter escape", "return operation;", ""],
    ["nested closure escape", "return () => operation(id);", ""],
    ["helper escape", "await operation(id);", "const escaped = changeTask; void escaped;"],
    ["ordinary caller", "await operation(id);", 'void changeTask("c", ordinary);'],
    ["missing argument", "await operation(id);", 'void changeTask("c");'],
    [
      "dynamic root",
      "await operation(id);",
      'void changeTask("c", Math.random() > 0.5 ? finish : discard);',
    ],
  ] as const)("refuses an unproved helper transfer: %s", async (_name, body, extra) => {
    await expect(
      deriveProject([{ path: "app/main.tsx", source: delegatedActionSource(body, extra) }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      }),
    ).rejects.toMatchObject({ code: "KST_ACTION_TRANSFER_UNSUPPORTED", fault: "user" });
  });

  test("keeps an exported module binding distinct from a same-named private action helper", async () => {
    const source = delegatedActionSource().replace(
      "export function App() {",
      [
        "function changeTask(id: string) { return id; }",
        "export { changeTask };",
        "export function App() {",
      ].join("\n"),
    );
    const derived = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const calls = derived.nativeSolidDataCompileWitness!.actionUses.filter(
      (use) => use.kind === "call",
    );
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(source.slice(call.delegation!.helper.start, call.delegation!.helper.end)).toBe(
        "async function changeTask(id: string, operation: (id: string) => Promise<boolean>) { await operation(id); }",
      );
    }
  });

  test.each([
    [
      "dynamic callee",
      'function makeSave(run: (title: string) => Promise<boolean>) { return async () => { await run("draft"); }; }',
      "const factories = { make: makeSave }; const handler = factories.make(run); void handler();",
      "KST_ACTION_TRANSFER_UNSUPPORTED",
    ],
    [
      "default parameter",
      'async function ordinary(_title: string): Promise<boolean> { return false; }\nfunction makeSave(run: (title: string) => Promise<boolean> = ordinary) { return async () => { await run("draft"); }; }',
      "const handler = makeSave(run); void handler();",
      "KST_ACTION_TRANSFER_UNSUPPORTED",
    ],
    [
      "default parameter after a `this` parameter",
      'async function ordinary(_title: string): Promise<boolean> { return false; }\nfunction makeSave(this: void, run: (title: string) => Promise<boolean> = ordinary) { return async () => { await run("draft"); }; }',
      "const handler = makeSave(run); void handler();",
      "KST_ACTION_TRANSFER_UNSUPPORTED",
    ],
    [
      "reassigned object member",
      'async function ordinary(_title: string): Promise<boolean> { return false; }\nfunction makeSave(context: { run: (title: string) => Promise<boolean> }) { return async () => { context.run = ordinary; await context.run("draft"); }; }',
      "const handler = makeSave({ run }); void handler();",
      "KST_ACTION_TRANSFER_UNSUPPORTED",
    ],
    [
      "spread object",
      'function makeSave(context: { run: (title: string) => Promise<boolean> }) { return async () => { await context.run("draft"); }; }',
      "const handler = makeSave({ ...{ run } }); void handler();",
      "KST_ACTION_TRANSFER_UNSUPPORTED",
    ],
  ] as const)(
    "refuses a seeded unsupported factory transfer: %s",
    async (_case, factory, use, code) => {
      const source = [
        'import { action, useAction } from "@solidjs/router";',
        'export async function persist(title: string): Promise<boolean> { "use server"; return title.length > 0; }',
        'export const save = action(persist, "save");',
        factory,
        "export function App() {",
        "  const run = useAction(save);",
        `  ${use}`,
        "  return <div />;",
        "}",
        "",
      ].join("\n");

      await expect(
        deriveProject([{ path: "app/main.tsx", source }], {
          routing: undefined,
          artifactPins: HANDLER_AUTHORING_PINS,
        }),
      ).rejects.toMatchObject({ code });
    },
  );

  test.each([
    ["conditional member", "const handler = makeSave({ run: flag ? run : ordinary });"],
    ["logical member", "const handler = makeSave({ run: flag && run || ordinary });"],
    [
      "conditional alias",
      "const selected = flag ? run : ordinary; const handler = makeSave({ run: selected });",
    ],
  ] as const)(
    "refuses incomplete managed origin provenance through a %s",
    async (_case, binding) => {
      const source = [
        'import { action, useAction } from "@solidjs/router";',
        'export async function persist(title: string): Promise<boolean> { "use server"; return title.length > 0; }',
        'export const save = action(persist, "save");',
        "function makeSave(context: { run: (title: string) => Promise<boolean> }) {",
        '  return async () => { await context.run("draft"); };',
        "}",
        "async function ordinary(_title: string): Promise<boolean> { return false; }",
        "export function App() {",
        "  const flag = false;",
        "  const run = useAction(save);",
        `  ${binding}`,
        "  void handler();",
        "  return <div />;",
        "}",
        "",
      ].join("\n");

      await expect(
        deriveProject([{ path: "app/main.tsx", source }], {
          routing: undefined,
          artifactPins: HANDLER_AUTHORING_PINS,
        }),
      ).rejects.toMatchObject({
        code: "KST_ACTION_TRANSFER_UNSUPPORTED",
        fault: "user",
        params: { reason: "ambiguous-origin" },
      });
    },
  );

  test("refuses an action origin hidden behind a conditional container alias", async () => {
    const source = [
      'import { action, useAction } from "@solidjs/router";',
      'export async function persist(title: string): Promise<boolean> { "use server"; return title.length > 0; }',
      'export const save = action(persist, "save");',
      "function makeSave(context: { run: (title: string) => Promise<boolean> }) {",
      '  return async () => { await context.run("draft"); };',
      "}",
      "async function ordinary(_title: string): Promise<boolean> { return false; }",
      "export function App() {",
      "  const flag = false;",
      "  const run = useAction(save);",
      "  const selected = [flag ? run : ordinary];",
      "  const chosen = selected[0];",
      "  const handler = makeSave({ run: chosen });",
      "  void handler();",
      "  return <div />;",
      "}",
      "",
    ].join("\n");

    await expect(
      deriveProject([{ path: "app/main.tsx", source }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      }),
    ).rejects.toMatchObject({ code: "KST_ACTION_TRANSFER_UNSUPPORTED", fault: "user" });
  });

  test.each([
    ["d12", "context.run(context.title())", "context.run"],
    ["d15", "run(title())", "run"],
    ["object-event", "context.run(context.title())", "context.run"],
  ] as const)(
    "conserves the full managed %s factory action call",
    async (variant, callText, calleeText) => {
      const files = handlerAuthoringSources(variant);
      const source = files.find((file) => file.path === "src/App.tsx")!.source;
      const derived = await deriveProject(files, {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      });
      const witness = derived.nativeSolidDataCompileWitness!;
      const calls = witness.actionUses.filter((use) => use.kind === "call");

      expect(
        calls.map((use) => ({
          call: source.slice(use.source.start, use.source.end),
          root: source.slice(use.actionRoot.start, use.actionRoot.end),
          occurrence: use.sourceUse.occurrencePath,
        })),
      ).toEqual([
        {
          call: callText,
          root: 'action(addTask, "add")',
          occurrence: expect.stringMatching(CANONICAL_OCCURRENCE_PATH),
        },
      ]);
      const input = clientInputForRevision({
        routing: undefined,
        project: compileProject(derived),
        projectId: `project-${variant}-managed-factory`,
        admittedServerReferences: derived.nativeServerReferences,
        nativeRouterActions: derived.nativeRouterActions,
        nativeRouterActionEmission: witness.actionEmission,
      });
      expect(
        input.nativeRouterActionEmission?.uses.find((use) => use.kinds.includes("call")),
      ).toMatchObject({ expectedText: calleeText });
      expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
    },
  );

  test("conserves retained submission aliases and factory calls across two exact action roots", async () => {
    const files = retainedClosureManagedCorrespondenceSources();
    const source = files.find((file) => file.path === "src/App.tsx")!.source;
    const derived = await deriveProject(files, {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const module = derived.files.find((file) => file.path === "src/App.tsx")!.module;
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(witness.actionRoots.map((root) => ({ key: root.key, within: root.within }))).toEqual([
      { key: { modulePath: "src/App.tsx", localName: "add" }, within: [] },
      { key: { modulePath: "src/App.tsx", localName: "remove" }, within: [] },
    ]);
    const rootsByName = new Map(
      witness.actionRoots.map((root) => [root.key.localName, root] as const),
    );
    expect(new Set(witness.actionRoots.map((root) => root.actionRootId)).size).toBe(2);
    for (const root of witness.actionRoots) {
      expect(nodeAtOccurrence(module.nf, root.nfOccurrencePath).kind).toBe("Call");
      expect(module.nf.children.map((node) => node.id)).toContain(root.declarationId);
    }

    const submissions = witness.actionUses.filter((use) => use.kind === "submissions");
    expect(
      submissions.map((use) => ({
        source: source.slice(use.source.start, use.source.end),
        root: source.slice(use.actionRoot.start, use.actionRoot.end),
      })),
    ).toEqual([
      { source: "submissionsFor(add)", root: 'action(addTask, "add")' },
      { source: "submissionsFor(remove)", root: 'action(removeTask, "remove")' },
    ]);
    for (const use of submissions) {
      expect(nodeAtOccurrence(module.nf, use.sourceUse.occurrencePath).kind).toBe("Call");
      expect(
        rootsByName.get(
          source.slice(use.actionRoot.start, use.actionRoot.end) === 'action(addTask, "add")'
            ? "add"
            : "remove",
        )?.actionRootId,
      ).toBe(use.actionRootId);
    }
    const submissionByRoot = new Map(submissions.map((use) => [use.actionRootId, use] as const));

    const operations = witness.actionUses.filter((use) => use.kind === "submission-operation");
    expect(
      operations.map((use) => ({
        operation: use.operation,
        call: source.slice(use.operationCall.start, use.operationCall.end),
        receiver: source.slice(use.sourceUse.start, use.sourceUse.end),
        root: source.slice(use.actionRoot.start, use.actionRoot.end),
      })),
    ).toEqual([
      {
        operation: "clear",
        call: "addHistory.at(-1)?.clear()",
        receiver: "addHistory",
        root: 'action(addTask, "add")',
      },
      {
        operation: "retry",
        call: "addHistory.at(-1)?.retry()",
        receiver: "addHistory",
        root: 'action(addTask, "add")',
      },
      {
        operation: "clear",
        call: "removeHistory.at(-1)?.clear()",
        receiver: "removeHistory",
        root: 'action(removeTask, "remove")',
      },
      {
        operation: "retry",
        call: "removeHistory.at(-1)?.retry()",
        receiver: "removeHistory",
        root: 'action(removeTask, "remove")',
      },
    ]);
    for (const operation of operations) {
      const submissionsUse = submissionByRoot.get(operation.actionRootId)!;
      expect(operation.submissionsUseSiteId).toBe(submissionsUse.actionUseSiteId);
      expect(operation.actionRoot).toEqual(submissionsUse.actionRoot);
      expect(nodeAtOccurrence(module.nf, operation.sourceUse.occurrencePath)).toMatchObject({
        kind: "Ident",
        atoms: [source.slice(operation.sourceUse.start, operation.sourceUse.end)],
      });
    }

    const factoryCalls = witness.actionUses.filter(
      (use) =>
        use.kind === "call" &&
        ['run("positional")', 'context.run("record")'].includes(
          source.slice(use.source.start, use.source.end),
        ),
    );
    expect(
      factoryCalls.map((use) => ({
        call: source.slice(use.source.start, use.source.end),
        root: source.slice(use.actionRoot.start, use.actionRoot.end),
        nf: nodeAtOccurrence(module.nf, use.sourceUse.occurrencePath).kind,
      })),
    ).toEqual([
      { call: 'run("positional")', root: 'action(addTask, "add")', nf: "Call" },
      { call: 'context.run("record")', root: 'action(removeTask, "remove")', nf: "Call" },
    ]);

    expect(new Set(witness.actionUses.map((use) => use.actionUseSiteId)).size).toBe(
      witness.actionUses.length,
    );
    expect(new Set(witness.actionEmission.uses.flatMap((use) => use.actionUseSiteIds))).toEqual(
      new Set(
        witness.actionUses
          .filter((use) => use.ownerSlot !== null)
          .map((use) => use.actionUseSiteId),
      ),
    );
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-retained-managed-correspondence",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: witness.actionEmission,
    });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
  });

  test("refuses a retained submission seed hidden in an unsupported record flow", async () => {
    const files = retainedClosureManagedCorrespondenceSources().map((file) =>
      file.path !== "src/App.tsx"
        ? file
        : {
            ...file,
            source: file.source
              .replace(
                "const addHistory = addSubmissions;",
                "const addHistory = { current: addSubmissions };",
              )
              .replaceAll("addHistory.at", "addHistory.current.at"),
          },
    );

    await expect(
      deriveProject(files, { routing: undefined, artifactPins: HANDLER_AUTHORING_PINS }),
    ).rejects.toMatchObject({
      code: "KST_ACTION_TRANSFER_UNSUPPORTED",
      fault: "user",
      params: { reason: "unsupported-transfer" },
    });
  });

  function recordActionSource(invoker: string, declarations: string): string {
    return [
      'import { action, useAction } from "@solidjs/router";',
      'export async function archiveTask(input: { id: string }): Promise<null> { "use server"; return null; }',
      'export async function restoreTask(input: { id: string }): Promise<null> { "use server"; return null; }',
      'export const archive = action(archiveTask, "archive");',
      'export const restore = action(restoreTask, "restore");',
      "async function ordinary(_input: { id: string }): Promise<null> { return null; }",
      "export function App(props: { flag: boolean; name: string }) {",
      `  ${invoker}`,
      "  const runRestore = useAction(restore);",
      declarations,
      "  return <div />;",
      "}",
      "",
    ].join("\n");
  }

  test("admits an object literal whose closure members call useAction invokers", async () => {
    const source = recordActionSource(
      "const runArchive = useAction(archive);",
      `
  const recordAction = {
    label: "Archive",
    capture: (row: { id: string; name: string }) => {
      const id = row.id;
      return { recordLabel: row.name, invoke: async () => { await runArchive({ id }); } };
    },
    undo: function (id: string) { return runRestore({ id }); },
  };
  void recordAction.capture({ id: "a", name: "A" }).invoke();`,
    );
    const derived = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness!;

    // The object stores closures, not an invoker: each call keeps its own root.
    expect(
      witness.actionUses
        .filter((use) => use.kind === "call")
        .map((use) => ({
          call: source.slice(use.source.start, use.source.end),
          root: source.slice(use.actionRoot.start, use.actionRoot.end),
        })),
    ).toEqual([
      { call: "runArchive({ id })", root: 'action(archiveTask, "archive")' },
      { call: "runRestore({ id })", root: 'action(restoreTask, "restore")' },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-object-closure-origin",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: witness.actionEmission,
    });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
  });

  // «» marks the refused span. Accessor and method members are refused earlier
  // by normalization (KST_UNSUPPORTED_SOURCE_FORM) and never reach the census.
  test.each([
    [
      "let-bound invoker",
      "let runArchive = «useAction(archive)»;",
      "const o = { invoke: () => runArchive({ id: props.name }) };",
      "mutable-binding",
    ],
    [
      "let alias of an invoker",
      "const runArchive = useAction(archive);",
      "let «current» = runArchive;\n  const o = { invoke: () => current({ id: props.name }) };",
      "mutable-binding",
    ],
    [
      "conditional member",
      "const runArchive = useAction(archive);",
      "const o = { run: «props.flag ? runArchive : ordinary» };",
      "ambiguous-origin",
    ],
    [
      "direct member",
      "const runArchive = useAction(archive);",
      "const o = { label: props.name, «runArchive» };",
      "unsupported-transfer",
    ],
    [
      "spread member",
      "const runArchive = useAction(archive);",
      "const o = { «...{ invoke: () => runArchive({ id: props.name }) }» };",
      "unsupported-transfer",
    ],
    [
      "computed key",
      "const runArchive = useAction(archive);",
      "const o = { «[props.name]: () => runArchive({ id: props.name })» };",
      "unsupported-transfer",
    ],
  ] as const)(
    "refuses an object literal carrying an action through a %s",
    async (_case, invoker, declarations, reason) => {
      const marked = recordActionSource(invoker, `  ${declarations}\n  void o;`);
      const start = marked.indexOf("«");
      const end = marked.indexOf("»") - 1;
      const source = marked.replace("«", "").replace("»", "");

      await expect(
        deriveProject([{ path: "app/main.tsx", source }], {
          routing: undefined,
          artifactPins: HANDLER_AUTHORING_PINS,
        }),
      ).rejects.toMatchObject({
        code: "KST_ACTION_TRANSFER_UNSUPPORTED",
        fault: "user",
        params: { reason, start, end },
      });
    },
  );

  test("retains an inline route-preload query carrier without a component owner", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { createRouter, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          'const Router = createRouter({ routes: [{ path: "/", preload: () => todos() }] });',
          "export default function App() { return <Router>{(props) => props.children}</Router>; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(witness.census.uses).toEqual([]);
    expect(witness.routePreloadQueries).toEqual([
      expect.objectContaining({
        sourceUse: expect.objectContaining({ path: "app/main.tsx", role: "call" }),
        routeOwners: [
          expect.objectContaining({
            modulePath: "app/main.tsx",
            routePath: "/",
            preloadTarget: expect.objectContaining({
              kind: "decl",
              key: { modulePath: "app/main.tsx", localName: "Router" },
            }),
          }),
        ],
      }),
    ]);
    expect(witness.routePreloadQueries[0]).not.toHaveProperty("ownerSlot");
  });

  test("correlates a named cross-module preload to its exact route module", async () => {
    const files: ProjectSource = [
      {
        path: "app/data.ts",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "",
        ].join("\n"),
      },
      {
        path: "app/preload.ts",
        source: [
          'import { todos } from "./data";',
          "export function preload() { return todos(); }",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { createRouter } from "@solidjs/router";',
          'import { preload } from "./preload";',
          'const Router = createRouter({ routes: [{ path: "/", preload }] });',
          "export default function App() { return <Router>{(props) => props.children}</Router>; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const carrier = derived.nativeSolidDataCompileWitness!.routePreloadQueries[0]!;
    expect(carrier.sourceUse.path).toBe("app/preload.ts");
    expect(carrier.routeOwners).toEqual([
      expect.objectContaining({ modulePath: "app/main.tsx", routePath: "/" }),
    ]);
  });

  test("carries exact preload parameter bindings through witness re-admission", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { createRouter, query } from "@solidjs/router";',
          'export async function load(id: string): Promise<string> { "use server"; return id; }',
          'export const todos = query(load, "todos");',
          'const Router = createRouter({ routes: [{ path: "/projects/:projectId",',
          "  preload: ({ params }: { params: { projectId: string } }) => todos(params.projectId),",
          "}] });",
          "export default function App() { return <Router>{(props) => props.children}</Router>; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const witness = derived.nativeSolidDataCompileWitness!;
    const carrier = witness.routePreloadQueries[0]!;
    const file = witness.project.files.find(
      (candidate) => candidate.path === carrier.sourceUse.path,
    )!;
    const view = nativeFactsViewOfCompileWitnessV1(witness);
    const parameterUse = view
      .references(file.path)
      .find(
        (row) => row.name === "params" && row.form === "ident" && row.binding?.kind === "parameter",
      );

    expect(parameterUse?.binding).toMatchObject({ parameterIndex: 0, parameterPath: ["params"] });
    expect(view.targetAt(file.path, parameterUse!.binding!.owner)).toEqual(
      carrier.routeOwners[0]!.preloadTarget,
    );
    const admitted = await admitNativeSolidDataCompileWitness(witness, compileProject(derived));
    expect(admitted.routePreloadQueries).toEqual(witness.routePreloadQueries);
  });

  test("binds an action through an optional `.with` call or an optional member", async () => {
    const source = [
      'import { action } from "@solidjs/router";',
      "export const save = action(async (prefix: string, data: FormData) => prefix + data.toString());",
      "export function App() {",
      '  const optionalCall = save.with?.("x");',
      '  const optionalMember = save?.with("y");',
      "  optionalCall; optionalMember;",
      "  return <div />;",
      "}",
      "",
    ].join("\n");
    const derived = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: PINS,
    });
    const bound = derived.nativeSolidDataCompileWitness!.actionUses.filter(
      (use) => use.kind === "bound",
    );
    expect(
      bound.map((use) => ({
        source: source.slice(use.source.start, use.source.end),
        boundArguments: use.boundArguments.map((argument) =>
          source.slice(argument.start, argument.end),
        ),
        remainingArguments: use.remainingArguments,
      })),
    ).toEqual([
      { source: 'save.with?.("x")', boundArguments: ['"x"'], remainingArguments: ["form-data"] },
      { source: 'save?.with("y")', boundArguments: ['"y"'], remainingArguments: ["form-data"] },
    ]);
  });

  test("admits a POST form with the exact URLSearchParams tail after binding its prefix", async () => {
    const source = [
      'import { action } from "@solidjs/router";',
      'export async function saveTask(prefix: string, form: URLSearchParams): Promise<{ readonly saved: string }> { "use server"; return { saved: prefix }; }',
      'export const save = action(saveTask, "native-data-save");',
      "export function App() {",
      '  return <form action={save.with("form")} method="post"><button type="submit">save</button></form>;',
      "}",
      "",
    ].join("\n");
    const derived = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    const boundUses = witness.actionUses.filter((use) => use.kind === "bound");
    const formUses = witness.actionUses.filter((use) => use.kind === "form");
    expect(boundUses).toHaveLength(1);
    expect(boundUses[0]).toMatchObject({ remainingArguments: ["url-search-params"] });
    expect(formUses).toHaveLength(1);
    expect(formUses[0]).toMatchObject({ method: "post", eligibility: "url-search-params" });
  });

  test("derives the closed action-use family with role-specific static facts", async () => {
    const derived = await derivedOf("action");
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(witness.actionRoots).toHaveLength(1);
    expect(new Set(witness.actionUses.map((use) => use.kind))).toEqual(
      new Set(["call", "invoker", "submissions", "bound", "hook", "form", "submission-operation"]),
    );
    expect(
      witness.actionUses
        .filter((use) => use.kind === "hook")
        .map((use) => use.member)
        .sort(),
    ).toEqual(["onSettled", "onSubmit"]);
    expect(
      witness.actionUses
        .filter((use) => use.kind === "submission-operation")
        .map((use) => use.operation)
        .sort(),
    ).toEqual(["clear", "retry"]);
    expect(
      witness.actionUses.find((use) => use.kind === "form" && use.attribute === "action"),
    ).toMatchObject({ method: "post", eligibility: "form-data" });
    expect(witness.actionUses.find((use) => use.kind === "invoker")).toMatchObject({
      invocation: "imperative",
      binding: expect.objectContaining({ path: "app/main.tsx" }),
    });
    expect(
      witness.actionUses.find((use) => use.kind === "call" && use.invocation === "direct"),
    ).toMatchObject({ invocation: "direct" });
    const source = actionFiles()[0]!.source;
    expect(
      witness.actionUses
        .filter((use) => use.kind === "call")
        .map((use) => ({
          invocation: use.invocation,
          source: source.slice(use.source.start, use.source.end),
        })),
    ).toEqual([
      { invocation: "imperative", source: 'invoke("todo", undefined)' },
      { invocation: "imperative", source: "bound(undefined)" },
      { invocation: "direct", source: 'save("todo", undefined)' },
    ]);
    for (const use of witness.actionUses) {
      expect(Object.keys(use.source).sort()).toEqual(["end", "path", "start"]);
    }
  });

  test("admits a witness with the action census it was built from, without deriving it again", async () => {
    const derived = await derivedOf("action");
    const witness = derived.nativeSolidDataCompileWitness!;
    const admitted = await admitNativeSolidDataCompileWitness(witness, compileProject(derived));
    expect(admitted.actionRoots).toBe(witness.actionRoots);
    expect(admitted.actionUses).toBe(witness.actionUses);
    expect(admitted.actionEmission).toBe(witness.actionEmission);
  });

  test("refuses form admission when the remaining callable type only contains FormData in a union", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { action as routerAction } from "@solidjs/router";',
          "export const save = routerAction(async (value: FormData | string) => String(value));",
          "export function App() {",
          '  return <form method="post" action={save} />;',
          "}",
          "",
        ].join("\n"),
      },
    ];

    await expect(
      deriveProject(files, { routing: undefined, artifactPins: PINS }),
    ).rejects.toMatchObject({
      code: "KST_ROUTER_FORM_BINDING_INVALID",
      fault: "user",
      params: expect.objectContaining({
        reason: "arguments",
        method: "post",
        eligibility: "ineligible",
      }),
      message:
        "KST_ROUTER_FORM_BINDING_INVALID: the form at app/main.tsx:4:38 binds the Router action declared at app/main.tsx:2:21, " +
        "whose function takes one argument not typed `FormData` or `URLSearchParams` after any .with " +
        "arguments; a form submit passes the action exactly one FormData. Give the server function the " +
        'single parameter `formData: FormData` and read each field with `formData.get("<input name>")`, ' +
        "or drop the form's action attribute and call the useAction invoker with the field values from onSubmit",
    });
  });

  test.each([
    ["get", 'method="get"'],
    ["absent", ""],
    ["dynamic", "method={method}"],
  ] as const)("refuses a %s managed Router form method", async (method, attribute) => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { action as routerAction } from "@solidjs/router";',
          'export const save = routerAction(async (value: URLSearchParams) => value.get("title"));',
          "export function App() {",
          ...(method === "dynamic" ? ['  const method = "post";'] : []),
          `  return <form ${attribute} action={save} />;`,
          "}",
          "",
        ].join("\n"),
      },
    ];

    await expect(
      deriveProject(files, { routing: undefined, artifactPins: PINS }),
    ).rejects.toMatchObject({
      code: "KST_ROUTER_FORM_BINDING_INVALID",
      fault: "user",
      params: expect.objectContaining({
        reason: "method",
        method,
        eligibility: "url-search-params",
      }),
      message: expect.stringMatching(
        /^KST_ROUTER_FORM_BINDING_INVALID: the form bound to a Router action at app\/main\.tsx:\d+:\d+ has .+; a Router form action needs the literal attribute `method="post"`$/,
      ),
    });
  });

  test("keeps native optimism over managed reads separate from Router action authority", async () => {
    const derived = await derivedOf("optimism");
    const witness = derived.nativeSolidDataCompileWitness!;
    const query = witness.census.queries[0]!;
    const hook = witness.actionUses.find(
      (use) => use.kind === "hook" && use.member === "onSubmit",
    )!;

    expect(witness.census.uses.map((use) => use.invocation).sort()).toEqual([
      "createOptimistic",
      "createOptimisticStore",
    ]);
    expect(witness.census.uses.every((use) => use.queryId === query.queryId)).toBe(true);
    expect(hook).not.toHaveProperty("queryId");
    expect(hook).not.toHaveProperty("queryUseSiteId");
    expect(hook).not.toHaveProperty("optimism");
    expect(JSON.stringify(witness.actionRoots)).not.toContain(query.queryId);
    expect(JSON.stringify(witness.actionUses)).not.toContain(query.queryId);
    expect(JSON.stringify(witness.actionEmission)).not.toContain(query.queryId);
  });

  test("preserves an indexed optional query use through witness admission and client emission", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { createMemo } from "solid-js";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'export async function loadTasks(_search: string): Promise<readonly { title: string }[]> { "use server"; return [{ title: "ready" }]; }',
          'export const tasks = withLiveRefresh(query(loadTasks, "tasks"));',
          "export function App() {",
          "  const title = createMemo(() => tasks(location.search)[0]?.title);",
          "  return <main>{title()}</main>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const source = files[0]!.source;
    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const compile = compileProject(derived);
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(witness.census.queries).toHaveLength(1);
    expect(witness.census.uses).toHaveLength(1);
    const witnessedUse = witness.census.uses[0]!;
    expect(witnessedUse).toMatchObject({
      invocation: "createMemo",
      queryId: witness.census.queries[0]!.queryId,
      sourceUse: { path: "app/main.tsx", role: "call" },
      printed: { role: "call" },
    });
    expect(source.slice(witnessedUse.sourceUse.start, witnessedUse.sourceUse.end)).toBe(
      "tasks(location.search)",
    );
    expect(
      nodeAtOccurrence(derived.files[0]!.module.nf, witnessedUse.sourceUse.occurrencePath).kind,
    ).toBe("ChainCall");

    const admitted = await admitNativeSolidDataCompileWitness(witness, compile);
    expect(admitted.queryCensus.uses).toHaveLength(1);
    expect(admitted.queryCensus.uses[0]!.queryUseSiteId).toBe(witnessedUse.queryUseSiteId);
    const input = clientInputForRevision({
      routing: undefined,
      project: compile,
      projectId: "project-t8-q1-optional-result",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterQueries: admitted.queryCensus,
    });
    const emitted = await emitRevision(input, await clientEcosystemBuilder());
    const emittedSource = new TextDecoder().decode(emitted.cold.bytes);
    expect(emittedSource).toContain("client._$bindManagedQueryReads");
    expect(emittedSource).toContain(witnessedUse.queryUseSiteId);
    expect(emittedSource).toContain("?.title");
    expect(emittedSource).not.toContain("tasks(location.search)");
  }, 60_000);

  test("preserves an optional query call through witness admission and client emission", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query, createAsync } from "@solidjs/router";',
          'export async function loadTasks(_search: string): Promise<readonly { title: string }[]> { "use server"; return [{ title: "ready" }]; }',
          'export const tasks = query(loadTasks, "tasks");',
          "export function App() {",
          "  const rows = createAsync(() => tasks?.(location.search));",
          "  return <main>{rows()?.[0]?.title}</main>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const source = files[0]!.source;
    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const compile = compileProject(derived);
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(witness.census.uses).toHaveLength(1);
    const witnessedUse = witness.census.uses[0]!;
    expect(witnessedUse).toMatchObject({
      invocation: "direct",
      sourceUse: { path: "app/main.tsx", role: "call" },
    });
    expect(source.slice(witnessedUse.sourceUse.start, witnessedUse.sourceUse.end)).toBe(
      "tasks?.(location.search)",
    );
    expect(
      nodeAtOccurrence(derived.files[0]!.module.nf, witnessedUse.sourceUse.occurrencePath).kind,
    ).toBe("ChainCall");

    const admitted = await admitNativeSolidDataCompileWitness(witness, compile);
    expect(admitted.queryCensus.uses[0]!.queryUseSiteId).toBe(witnessedUse.queryUseSiteId);
    const emitted = await emitRevision(
      clientInputForRevision({
        routing: undefined,
        project: compile,
        projectId: "project-optional-query-call",
        admittedServerReferences: derived.nativeServerReferences,
        nativeRouterQueries: admitted.queryCensus,
      }),
      await clientEcosystemBuilder(),
    );
    const emittedSource = new TextDecoder().decode(emitted.cold.bytes);
    expect(emittedSource).toContain(witnessedUse.queryUseSiteId);
    expect(emittedSource).not.toContain("tasks?.(location.search)");
  }, 60_000);

  test("emits arbitrary native optimism unchanged around QueryRuntime-backed reads", async () => {
    const derived = await derivedOf("optimism");
    const witness = derived.nativeSolidDataCompileWitness!;
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-t4c-native-optimism",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterQueries: witness.census,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: witness.actionEmission,
    });
    const emitted = await emitRevision(input, await clientEcosystemBuilder());
    const source = new TextDecoder().decode(emitted.cold.bytes);

    expect(source).toContain("createOptimistic");
    expect(source).toContain("createOptimisticStore");
    expect(source).toContain(".onSubmit");
    expect(source).toContain("Math.random");
    expect(source).toContain("client._$bindManagedQueryReads");
    expect(source).toMatch(/createOptimistic\(\(\) => _\$mq\$/u);
    expect(source).toMatch(/createOptimisticStore\(\(\) => \(\{\s*value: _\$mq\$/u);
    expect(source).not.toContain("managedOptimism");
    expect(Object.keys(input).filter((key) => /optim/u.test(key))).toEqual([]);
  });

  test("recognizes aliases but leaves shadowed Router lookalikes out of the census", async () => {
    const files: ProjectSource = [
      {
        path: "app/data.ts",
        source: [
          'import { action as routerAction } from "@solidjs/router";',
          "export const save = routerAction(async (value: string) => value);",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { useAction as routerUseAction } from "@solidjs/router";',
          'import { save as persist } from "./data";',
          "export function App() {",
          "  const admitted = routerUseAction(persist);",
          "  const useAction = () => undefined;",
          "  const ordinary = useAction(persist);",
          "  return <div />;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const witness = (await deriveProject(files, { routing: undefined, artifactPins: PINS }))
      .nativeSolidDataCompileWitness!;
    expect(witness.actionUses.filter((use) => use.kind === "invoker")).toHaveLength(1);
  });

  test("admits the exact component-body Router invoker as a handler and capture", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { action, useAction } from "@solidjs/router";',
          'export const save = action(async () => "saved");',
          "export function App() {",
          "  const invoke = useAction(save);",
          "  function run() { void invoke(); }",
          "  return <button onClick={invoke} onFocus={run}>save</button>;",
          "}",
          "",
        ].join("\n"),
      },
    ];

    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(witness.actionUses.find((use) => use.kind === "invoker")).toMatchObject({
      binding: expect.objectContaining({ path: "app/main.tsx" }),
      lexicalOwner: expect.objectContaining({ kind: "component", name: "App" }),
      actionRoot: {
        path: "app/main.tsx",
        ...spanOf(files[0]!.source, 'action(async () => "saved")'),
      },
    });
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-t7b-invoker-binding",
      nativeRouterActionEmission: witness.actionEmission,
    });
    expect(
      input.nativeRouterActionEmission?.uses.find((use) => use.kinds.includes("invoker")),
    ).toMatchObject({ kinds: expect.arrayContaining(["invoker"]) });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
    expect(derived.files[0]!.module.componentNodes.has("App")).toBe(true);
  });

  test("admits arbitrary call-initialized component locals without native Router authority", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          "function otherCall() { return () => undefined; }",
          "export function App() {",
          "  const arbitrary = otherCall();",
          "  return <button onClick={arbitrary}>save</button>;",
          "}",
          "",
        ].join("\n"),
      },
    ];

    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const module = derived.files[0]!.module;
    const witness = derived.nativeSolidDataCompileWitness!;

    // Ordinary call results are retained source values. Their callability and
    // compatibility with a native event are installed checker authority, not a
    // raw producer-shape decision in the daemon.
    expect([...(module.retainedCompiledExpressions ?? [])]).toContainEqual(
      expect.objectContaining({ kind: "Ident", atoms: ["arbitrary"] }),
    );
    expect(witness.actionRoots).toEqual([]);
    expect(witness.actionUses).toEqual([]);
    expect(witness.actionEmission).toEqual({ occurrenceIds: [], uses: [] });
    expect(module.bindings).toEqual([]);
    expect([...module.liftedNodes]).toEqual([]);
  });

  test("refuses a mutable useAction invoker binding", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { action, useAction } from "@solidjs/router";',
          'export const save = action(async () => "saved");',
          "export function App() {",
          "  let invoke = useAction(save);",
          '  invoke = () => Promise.resolve("reassigned");',
          "  return <button onClick={invoke}>save</button>;",
          "}",
          "",
        ].join("\n"),
      },
    ];

    await expect(deriveProject(files)).rejects.toMatchObject({
      code: "KST_ELEMENT_BINDING_INVALID",
    });
  });

  test("re-admits the same frozen witness and refuses a structural clone", async () => {
    const derived = await derivedOf("action");
    const witness = derived.nativeSolidDataCompileWitness!;
    const admitted = await admitNativeSolidDataCompileWitness(witness, compileProject(derived));
    expect(Object.isFrozen(witness)).toBe(true);
    expect(admitted.actionUses).toEqual(witness.actionUses);
    await expect(
      admitNativeSolidDataCompileWitness({ ...witness } as typeof witness, compileProject(derived)),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
      fault: "system",
      params: { reason: "malformed-admission" },
    });
    // The optimistic mapping read (P3) refuses a witness admission did not issue.
    expect(optimisticMappingsOfCompileWitness(witness)).toEqual([]);
    expect(() => optimisticMappingsOfCompileWitness({ ...witness } as typeof witness)).toThrow(
      expect.objectContaining({
        code: "KST_COMPILE_WITNESS_INVALID",
        params: { reason: "malformed-admission" },
      }),
    );
  });

  test("passes only detached action occurrences to the emitter and consumes each once", async () => {
    const derived = await derivedOf("action");
    const witness = derived.nativeSolidDataCompileWitness!;
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-t3c-actions",
      nativeRouterActionEmission: witness.actionEmission,
    });
    expect(input.nativeRouterActionEmission?.uses).toHaveLength(witness.actionEmission.uses.length);
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
    expect(input.nativeRouterActionEmission?.uses).not.toEqual(witness.actionUses);
    await expect(emitRevision(input, await clientEcosystemBuilder())).resolves.toMatchObject({
      cold: expect.objectContaining({ bytes: expect.any(Uint8Array) }),
    });
  });

  test("refuses missing, duplicate, extra, and leftover emitter occurrences", async () => {
    const derived = await derivedOf("action");
    const witness = derived.nativeSolidDataCompileWitness!;
    const compile = compileProject(derived);
    const valid = clientInputForRevision({
      routing: undefined,
      project: compile,
      projectId: "project-t3c-action-refusal",
      nativeRouterActionEmission: witness.actionEmission,
    });
    const emission = valid.nativeRouterActionEmission!;
    const first = emission.uses[0]!;
    expect(() =>
      assertNativeRouterActionUsesForRevision({
        ...valid,
        nativeRouterActionEmission: {
          ...emission,
          uses: [
            {
              ...first,
              printed: { ...first.printed, startLine: 999, endLine: 999 },
            },
          ],
        },
      }),
    ).toThrow(/no exact emitted marker/u);
    expect(() =>
      assertNativeRouterActionUsesForRevision({
        ...valid,
        nativeRouterActionEmission: {
          ...emission,
          uses: emission.uses.slice(1),
        },
      }),
    ).toThrow(/missing occurrence/u);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compile,
        projectId: "project-t3c-action-duplicate",
        nativeRouterActionEmission: {
          occurrenceIds: witness.actionEmission.occurrenceIds,
          uses: [witness.actionEmission.uses[0]!, witness.actionEmission.uses[0]!],
        },
      }),
    ).toThrow(/missing or duplicated/u);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compile,
        projectId: "project-t3c-action-duplicate-id",
        nativeRouterActionEmission: {
          occurrenceIds: [witness.actionEmission.occurrenceIds[0]!],
          uses: [
            {
              ...witness.actionEmission.uses[0]!,
              actionUseSiteIds: [first.actionUseSiteIds[0]!, first.actionUseSiteIds[0]!],
            },
          ],
        },
      }),
    ).toThrow(/IDs are malformed/u);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compile,
        projectId: "project-t3c-action-extra",
        nativeRouterActionEmission: {
          occurrenceIds: [witness.actionEmission.occurrenceIds[0]!],
          uses: [{ ...witness.actionEmission.uses[0]!, extra: true }],
        } as unknown as NativeRouterActionEmissionProjectionInput,
      }),
    ).toThrow(/shape is not closed/u);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compile,
        projectId: "project-t3c-action-source-mismatch",
        nativeRouterActionEmission: {
          occurrenceIds: [witness.actionEmission.occurrenceIds[0]!],
          uses: [
            {
              ...witness.actionEmission.uses[0]!,
              sourceUse: { ...witness.actionEmission.uses[0]!.sourceUse, path: "elsewhere.tsx" },
            },
          ],
        },
      }),
    ).toThrow(/source-use has no exact canonical correspondence/u);
    expect(() =>
      assertNativeRouterActionUsesForRevision({
        declarations: valid.declarations.filter(
          (declaration) => declaration.def !== first.ownerSlot,
        ),
        nativeRouterActionEmission: emission,
      }),
    ).toThrow(/has no emitted owner/u);

    const ownerIndex = valid.declarations.findIndex(
      (declaration) => declaration.def === first.ownerSlot,
    );
    const owner = valid.declarations[ownerIndex]!;
    const start = printedOffset(owner.source, first.printed.startLine, first.printed.startColumn);
    const end = printedOffset(owner.source, first.printed.endLine, first.printed.endColumn);
    const mutated =
      owner.source.slice(0, start) + "x".repeat(end - start) + owner.source.slice(end);
    expect(mutated).not.toBe(owner.source);
    expect(() =>
      assertNativeRouterActionUsesForRevision({
        declarations: valid.declarations.map((declaration, index) =>
          index === ownerIndex ? { ...declaration, source: mutated } : declaration,
        ),
        nativeRouterActionEmission: emission,
      }),
    ).toThrow(/emitted bytes changed/u);
  });
});

describe("native compiler correspondence", () => {
  test("keeps core, Router, user, shadowed, and unresolved action bindings distinct", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { action, action as coreAction } from "solid-js";',
          'import { action as routerAction } from "@solidjs/router";',
          "export const directCore = action(function* task(): Generator<void, number, void> {",
          "  yield;",
          "  return 1;",
          "});",
          "export const aliasedCore = coreAction(async function* asyncTask(): AsyncGenerator<void, number, void> {",
          "  yield;",
          "  return 2;",
          "});",
          "export const routed = routerAction(async (value: string) => value);",
          "export function App() { return <div />; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const file = derived.files[0]!;
    const core = file.module.nf.children.filter((node) => node.kind === "CoreActionDecl");
    const routed = file.module.nf.children.find((node) => node.kind === "RouterClientActionDecl")!;

    expect(core.map((node) => node.atoms[0])).toEqual(["directCore", "aliasedCore"]);
    expect(core[0]!.children[0]?.children[2]).toMatchObject({
      kind: "FunctionExpr",
      atoms: ["generator", "task"],
    });
    expect(core[1]!.children[0]?.children[2]).toMatchObject({
      kind: "FunctionExpr",
      atoms: ["async-generator", "asyncTask"],
    });
    expect(routed.atoms).toEqual(["routed"]);
    expect(derived.nativeSolidDataCompileWitness!.actionRoots).toEqual([
      expect.objectContaining({
        declarationKind: "RouterClientActionDecl",
        declarationId: routed.id,
      }),
    ]);
    expect(
      derived.nativeSolidDataCompileWitness!.actionRoots.some((root) =>
        core.some((node) => node.id === root.declarationId),
      ),
    ).toBe(false);
    expect(derived.nativeRouterActions).toEqual({ actions: [], roots: [], emission: [] });

    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-t7c-action-bindings",
      nativeRouterActionEmission: derived.nativeSolidDataCompileWitness!.actionEmission,
    });
    const emitted = await emitRevision(input, await clientEcosystemBuilder());
    const emittedSource = new TextDecoder().decode(emitted.cold.bytes);
    expect(emittedSource).toContain("function* task");
    expect(emittedSource).toContain("async function* asyncTask");
    expect(emittedSource).toContain("coreAction");
    expect(emittedSource).toContain("routerAction");

    const ordinaryFiles: ProjectSource = [
      {
        path: "app/ordinary.tsx",
        source: [
          "function action(value: unknown): unknown { return value; }",
          "export const ordinary = action(() => 1);",
          "export function Ordinary({ action }: { action: (value: unknown) => void }) {",
          "  const shadowed = action(() => 2);",
          "  void shadowed;",
          "  return <div />;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const ordinaryProject = await normalizeProjectModules(ordinaryFiles, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    expect(
      ordinaryProject.files[0]!.nf.children.find(
        (node) => node.kind === "VarDecl" && node.children[0]?.atoms[0] === "ordinary",
      ),
    ).toBeDefined();
    expect(JSON.stringify(ordinaryProject.files[0]!.nf)).not.toMatch(
      /(?:Core|RouterClient|RouterServer)ActionDecl/u,
    );

    // An unbound `action` is neither lowered nor repaired to a Router import: it refuses as unbound.
    for (const [path, source] of [
      ["app/unresolved.ts", "export const ordinary = action(() => 3);\n"],
      [
        "app/unresolved-named.ts",
        'export async function save(): Promise<number> { "use server"; return 3; }\nexport const ordinary = action(save);\n',
      ],
    ] as const) {
      await expect(
        normalizeProjectModules([{ path, source }], {
          catalogRecords: NO_CATALOG_RECORDS_V1,
          admitsVehicleSpecifier: () => true,
        }),
      ).rejects.toMatchObject({
        code: "KST_UNRESOLVED_IDENTIFIER",
        repair: { id: "declare-element-reference", params: { name: "action" } },
      });
    }
  }, 60_000);

  test("joins managed source and NF identity through the admitted witness into current emission", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { action as routerAction, query, useAction } from "@solidjs/router";',
          'import { createMemo } from "solid-js";',
          'export async function load(): Promise<string> { "use server"; return "ready"; }',
          'export async function save(): Promise<string> { "use server"; return "saved"; }',
          'export const todos = query(load, "todos");',
          "export const saveTodo = routerAction(save);",
          "export function App() {",
          "  const rows = createMemo(() => todos());",
          "  const invoke = useAction(saveTodo);",
          "  invoke();",
          '  return <form method="post" action={saveTodo}><div>{rows()}</div></form>;',
          "}",
          "",
        ].join("\n"),
      },
    ];
    const source = files[0]!.source;
    const normalized = await normalizeProjectModules(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const derived = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const compile = compileProject(derived);
    const witness = derived.nativeSolidDataCompileWitness!;
    const admitted = await admitNativeSolidDataCompileWitness(witness, compile);
    const root = admitted.actionRoots[0]!;
    const actionSpan = spanOf(source, "routerAction(save)");
    const actionDecl = derived.files[0]!.module.nf.children.find(
      (node) => node.kind === "RouterServerActionDecl",
    )!;
    const queryDecl = derived.files[0]!.module.nf.children.find(
      (node) => node.kind === "RouterServerQueryDecl",
    )!;
    const querySpan = spanOf(source, 'query(load, "todos")');

    expect(root).toMatchObject({
      key: { modulePath: "app/main.tsx", localName: "saveTodo" },
      within: [],
    });
    const invoker = admitted.actionUses.find((use) => use.kind === "invoker")!;
    expect(invoker.actionRoot).toEqual({
      path: "app/main.tsx",
      start: actionSpan.start,
      end: actionSpan.end,
    });
    expect(root.declarationId).toBe(actionDecl.id);
    const exactQuerySourceUses = sourceUseRowsV1(normalized.files[0]!)!.filter(
      (row) => row.role === "call" && row.start === querySpan.start && row.end === querySpan.end,
    );
    expect(exactQuerySourceUses).toHaveLength(1);
    expect(
      nodeAtOccurrence(normalized.files[0]!.nf, exactQuerySourceUses[0]!.occurrencePath).kind,
    ).toBe("Call");
    expect(
      normalized.files[0]!.nf.children.find((node) => node.kind === "RouterServerQueryDecl")?.id,
    ).toBe(queryDecl.id);
    expect(queryDecl.children[0]?.kind).toBe("Call");
    expect(queryDecl.children[0]?.children[0]).toMatchObject({
      kind: "Ident",
      atoms: ["query"],
    });
    expect(admitted.queryCensus.queries).toEqual([
      expect.objectContaining({ declarationId: queryDecl.id, routerKey: "todos" }),
    ]);
    expect(admitted.queryCensus.uses).toEqual([
      expect.objectContaining({
        invocation: "createMemo",
        queryId: admitted.queryCensus.queries[0]!.queryId,
        sourceUse: expect.objectContaining({ path: "app/main.tsx", role: "call" }),
      }),
    ]);
    const queryUse = admitted.queryCensus.uses[0]!;
    expect(source.slice(queryUse.sourceUse.start, queryUse.sourceUse.end)).toBe("todos()");
    const queryUseNode = nodeAtOccurrence(
      derived.files[0]!.module.nf,
      queryUse.sourceUse.occurrencePath,
    );
    expect(queryUseNode.kind).toBe("Call");
    expect(queryUseNode.children[0]).toMatchObject({
      kind: "Ident",
      atoms: ["todos"],
    });
    expect(admitted.actionUses.map((row) => row.kind).sort()).toEqual(["call", "form", "invoker"]);
    for (const use of admitted.actionUses) {
      expect(source.slice(use.source.start, use.source.end).length).toBeGreaterThan(0);
      expect(use.actionRootId).toBe(root.actionRootId);
      expect(use).not.toHaveProperty("serverReferenceId");
      expect(use).not.toHaveProperty("actionProjectionId");
    }
    expect(nativeRouterWitnessOwnerKindV1(witness)).toBe("generated-root");
    expect(witness).not.toHaveProperty("actions");
    expect(witness).not.toHaveProperty("routes");
    expect(witness.census).not.toHaveProperty("cache");

    const projection = derived.nativeRouterActions!;
    expect(projection.roots).toEqual([
      expect.objectContaining({
        actionRootId: root.actionRootId,
        declarationId: actionDecl.id,
        actionProjectionId: projection.actions[0]!.actionProjectionId,
      }),
    ]);
    expect(projection.actions[0]!.declarationSiteId).toBe(actionDecl.id);

    const admittedArtifact = assembleNativeSolidDataOperations({
      operationReferences: derived.nativeServerReferences!,
      queryReferences: derived.nativeRouterQueryReferences!.serverReferences,
      queryCensus: admitted.queryCensus,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness,
        generatedRootEntrySlot: "app/main.tsx#App",
      }),
      routerActions: projection,
    });
    const releaseImageOperations = decodeNativeSolidDataOperations(
      nativeSolidDataOperationsEntryBytesOf(admittedArtifact),
    );
    expect(admittedArtifact.entry.key).toBe(NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY);
    expect(releaseImageOperations.actions).toEqual([
      {
        actionProjectionId: projection.actions[0]!.actionProjectionId,
        declarationSiteId: root.declarationId,
        serverReferenceId: projection.actions[0]!.serverReferenceId,
      },
    ]);
    expect(
      releaseImageOperations.exports.filter(
        (row) => row.projectionId === projection.actions[0]!.actionProjectionId,
      ),
    ).toEqual([]);

    const input = clientInputForRevision({
      routing: undefined,
      project: compile,
      projectId: "project-t7c-managed-correspondence",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterQueries: admitted.queryCensus,
      nativeRouterActions: projection,
      nativeRouterActionEmission: admitted.actionEmission,
      nativeSolidDataOperations: admittedArtifact,
    });
    expect(() => assertNativeRouterActionUsesForRevision(input)).not.toThrow();
    const emitted = await emitRevision(input, await clientEcosystemBuilder());
    const emittedSource = new TextDecoder().decode(emitted.cold.bytes);
    expect(emitted.managedRouterActionEmission).toEqual(projection.emission);
    expect(emittedSource).toContain("client._$bindManagedQueryReads");
    expect(emittedSource).toContain(admitted.queryCensus.queries[0]!.queryId);
    // Compiled code names the query by its source key; the release's reference id stays out of it.
    expect(emittedSource).not.toContain(admitted.queryCensus.queries[0]!.sourceServerReferenceId);
    expect(emittedSource).toContain(admitted.queryCensus.uses[0]!.queryUseSiteId);
    expect(emittedSource).toContain(projection.actions[0]!.actionProjectionId);
    expect(emittedSource).not.toContain(projection.actions[0]!.serverReferenceId);
    const actionReference = derived.nativeServerReferences!.references.find(
      (row) => row.serverReferenceId === projection.actions[0]!.serverReferenceId,
    )!;
    expect(emittedSource).toContain(
      nativeCallableKeyOf({
        callableId: actionReference.callableId,
        transport: actionReference.transport,
      }),
    );
    expect(emittedSource).not.toContain("query.set");
    expect(emittedSource).not.toContain("ReleaseImageId");
  }, 60_000);
});

/**
 * The witness's correspondences cover the modules its derivation read, hop modules included, so
 * KST_COMPILE_WITNESS_INVALID means "a module the witness read changed": an edit of a read module refuses, an edit of
 * a module it did not read admits the same rows.
 */
describe("the compile witness's read modules", () => {
  const READ_FILES: Readonly<Record<string, string>> = {
    // The query key is a constant in another module.
    "app/keys.ts": 'export const TODOS_KEY = "todos";\n',
    // The query's source calls a helper through a re-export: the server-code walk reads both
    // modules, the re-export only through the reference row's resolution reads.
    "app/clean.ts": "export function clean(value: string): string { return value.trim(); }\n",
    "app/util.ts": 'export { clean } from "./clean";\n',
    // An imported `let` the source reads: a closure contributor of its operation that only the
    // operation's contributor paths name (the server-code walk follows declarations, not bindings).
    "app/counter.ts": "export let calls = 0;\n",
    "app/ops.ts":
      'import { GET } from "@solidjs/web/server-functions";\nimport { clean } from "./util";\nimport { calls } from "./counter";\n' +
      "export const load = GET(async (): Promise<string> => { \"use server\"; return clean(' x ') + String(calls); });\n",
    "app/data.ts":
      'import { query } from "@solidjs/router";\nimport { load } from "./ops";\n' +
      'import { TODOS_KEY } from "./keys";\nexport const todos = query(load, TODOS_KEY);\n',
    // The use site imports the query through a re-export.
    "app/barrel.ts": 'export { todos } from "./data";\n',
    // A client helper the use-site module calls: no query, action or route reads it.
    "app/label.ts": 'export function label(text: string): string { return text + "!"; }\n',
    "app/list.tsx":
      'import { createMemo } from "solid-js";\nimport { todos } from "./barrel";\n' +
      'import { label } from "./label";\n' +
      'export function List() { const value = createMemo(() => todos()); return <p>{label("list")}{value()}</p>; }\n',
    // A route component with no data, imported through a re-export: the Router tree reads both,
    // the re-export through the route module's resolution reads.
    "app/about.tsx": "export function About() { return <p>about</p>; }\n",
    "app/pages.ts": 'export { About } from "./about";\n',
    "app/main.tsx":
      'import { createRouter } from "@solidjs/router";\nimport { List } from "./list";\n' +
      'import { About } from "./pages";\n' +
      'const Router = createRouter({ routes: [{ path: "/", component: List }, { path: "/about", component: About }] });\n' +
      "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
  };
  const derive = (edits: Readonly<Record<string, string>> = {}) =>
    deriveProject(
      Object.entries({ ...READ_FILES, ...edits }).map(([path, source]) => ({ path, source })),
      { routing: undefined, artifactPins: PINS },
    );
  let base: ReturnType<typeof deriveProject> | undefined;
  const baseProject = () => (base ??= derive());
  // An edit that changes the module's NF id and nothing any other module reads.
  const appended = (path: string) => ({ [path]: `${READ_FILES[path]}export const edited = 1;\n` });

  test("records each read module, hop modules included, and no other", async () => {
    const witness = (await baseProject()).nativeSolidDataCompileWitness!;
    expect(witness.readPaths).toEqual([
      "app/about.tsx",
      "app/barrel.ts",
      "app/clean.ts",
      "app/counter.ts",
      "app/data.ts",
      "app/keys.ts",
      "app/list.tsx",
      "app/main.tsx",
      "app/ops.ts",
      "app/pages.ts",
      "app/util.ts",
    ]);
  });

  test.each([
    ["a query key constant imported from another module", "app/keys.ts"],
    ["a use-site import through a re-export", "app/barrel.ts"],
    ["a server operation's closure contributor", "app/counter.ts"],
    ["a module server code reaches", "app/clean.ts"],
    ["a server-code reference through a re-export", "app/util.ts"],
    ["a module the Router tree reads", "app/about.tsx"],
    ["a re-export a route module resolves through", "app/pages.ts"],
    ["the query's declaring module", "app/data.ts"],
  ])(
    "refuses KST_COMPILE_WITNESS_INVALID after an edit of %s",
    { timeout: 60_000 },
    async (_name, path) => {
      const witness = (await baseProject()).nativeSolidDataCompileWitness!;
      const edited = await derive(appended(path));
      await expect(
        admitNativeSolidDataCompileWitness(witness, compileProject(edited)),
      ).rejects.toMatchObject({
        code: "KST_COMPILE_WITNESS_INVALID",
        params: { reason: "identity-mismatch" },
      });
    },
  );

  test(
    "admits the same rows after an edit of a module it did not read",
    { timeout: 60_000 },
    async () => {
      const derived = await baseProject();
      const witness = derived.nativeSolidDataCompileWitness!;
      const edited = await derive({
        "app/label.ts": 'export function label(text: string): string { return text + "?"; }\n',
      });
      const before = await admitNativeSolidDataCompileWitness(witness, compileProject(derived));
      await expect(
        admitNativeSolidDataCompileWitness(witness, compileProject(edited)),
      ).resolves.toEqual(before);
      // A witness derived over the edited project carries the same rows.
      expect(edited.nativeSolidDataCompileWitness!.census).toEqual(witness.census);
    },
  );

  test("refuses a read module's changed imports or absence, not an unread one's", async () => {
    const derived = await baseProject();
    const witness = derived.nativeSolidDataCompileWitness!;
    const compile = compileProject(derived);
    const withoutImports = (path: string): NormProject => ({
      ...compile,
      files: compile.files.map((file) => (file.path === path ? { ...file, imports: [] } : file)),
    });
    await expect(
      admitNativeSolidDataCompileWitness(witness, withoutImports("app/list.tsx")),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
      params: { reason: "identity-mismatch" },
    });
    await expect(
      admitNativeSolidDataCompileWitness(witness, {
        ...compile,
        files: compile.files.filter((file) => file.path !== "app/keys.ts"),
      }),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
      params: { reason: "identity-mismatch" },
    });
    await expect(
      admitNativeSolidDataCompileWitness(witness, withoutImports("app/label.ts")),
    ).resolves.toBeDefined();
    await expect(
      admitNativeSolidDataCompileWitness(witness, {
        ...compile,
        autofixCount: compile.autofixCount + 1,
        files: compile.files.filter((file) => file.path !== "app/label.ts"),
      }),
    ).resolves.toBeDefined();
  });
});
