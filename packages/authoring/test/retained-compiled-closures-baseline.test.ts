import { describe, expect, test } from "vitest";

import { admitWireProject, normalizeProjectModules, printProject } from "@karst/nf-transform";
import { deriveRetainedCallableFacts, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

import { deriveProject, normalizeOptionsForDerive } from "../src/project-derive";
import {
  HANDLER_AUTHORING_PINS,
  RETAINED_CLOSURE_FACTORY_RESULT_SOURCE,
  RETAINED_CLOSURE_HANDLER_WRITE_SOURCE,
  RETAINED_CLOSURE_MODULE_LOCAL_SOURCE,
  RETAINED_CLOSURE_NAMED_CLEANUP_SOURCE,
  RETAINED_CLOSURE_NESTED_INLINE_SOURCE,
  RETAINED_CLOSURE_NESTED_NAMED_SOURCE,
  RETAINED_CLOSURE_READ_WRITE_SOURCE,
  retainedClosureManagedSources,
} from "./fixtures/solid-handler-authoring";

const oneFile = (source: string) => [{ path: "src/App.tsx", source }];

function occurrenceNode(root: NormNode, path: readonly number[]): NormNode {
  return path.reduce((node, index) => node.children[index]!, root);
}

async function canonicalWire(source: string) {
  const normalized = await normalizeProjectModules(oneFile(source), {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const files = normalized.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
  return admitWireProject(files, "wire");
}

async function expectCanonicalRoundTrip(sources: readonly { path: string; source: string }[]) {
  const first = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive({}),
  });
  const printed = printProject(first).map(({ path, text }) => ({ path, source: text }));
  const second = await normalizeProjectModules(printed, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive({}),
  });

  expect(second.files.map(({ path, nf }) => ({ path, id: nf.id }))).toEqual(
    first.files.map(({ path, nf }) => ({ path, id: nf.id })),
  );
  expect(printProject(second)).toEqual(printProject(first));
  const wire = second.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
  await expect(admitWireProject(wire, "wire")).resolves.toBeTruthy();
}

describe("retained compiled closures baseline", () => {
  test.each([
    "<button onClick={() => retry()}>Retry</button>",
    "<div><button onClick={() => retry()}>Retry</button></div>",
    "<><button onClick={() => retry()}>Retry</button></>",
  ])("discovers retained handlers inside JSX-valued props: %s", async (fallback) => {
    const sources = oneFile(`
      import { Errored } from "solid-js";
      export function App() {
        const state = { retries: 0 };
        function retry() { state.retries += 1; }
        return <Errored fallback={${fallback}}><div /></Errored>;
      }
    `);
    const normalized = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive({}),
    });
    const facts = deriveRetainedCallableFacts({
      files: normalized.files.map(({ path, nf, imports }) => ({ path, module: nf, imports })),
    });
    expect(facts.status).toBe("admitted");
    if (facts.status !== "admitted") return;
    expect([...facts.retainedClosures.values()]).toContainEqual(
      expect.objectContaining({
        occurrence: expect.objectContaining({ role: "callable" }),
        dependencies: expect.arrayContaining([
          expect.objectContaining({ reference: expect.objectContaining({ name: "retry" }) }),
        ]),
      }),
    );
    const derived = await deriveProject(sources);
    expect([...derived.files[0]!.module.admittedClosures.values()]).toContainEqual(
      expect.objectContaining({
        occurrence: expect.objectContaining({ role: "callable" }),
        dependencies: expect.arrayContaining([
          expect.objectContaining({ reference: expect.objectContaining({ name: "state" }) }),
        ]),
      }),
    );
    await expectCanonicalRoundTrip(sources);
  });

  // Lifted-node admission visits JSX inside any child expression, so the canonical ledger must
  // scan an array or object of JSX in element content too, though no identifier there can carry a
  // callable (a template's optional member prints `{[<div>...</div>]}`).
  test.each([
    "{[<button onClick={() => retry()}>Retry</button>]}",
    "{[<div><button onClick={() => retry()}>Retry</button></div>]}",
    "{{ shown: <button onClick={() => retry()}>Retry</button> }.shown}",
    "{true ? <button onClick={() => retry()}>Retry</button> : null}",
  ])(
    "admits handlers inside a JSX array, object or literal-only ternary in element content: %s",
    async (content) => {
      const sources = oneFile(`
      export function App() {
        const state = { retries: 0 };
        function retry() { state.retries += 1; }
        return <section>${content}</section>;
      }
    `);
      const derived = await deriveProject(sources);
      expect([...derived.files[0]!.module.admittedClosures.values()]).toContainEqual(
        expect.objectContaining({
          occurrence: expect.objectContaining({ role: "callable" }),
          disposition: "retained-compiled",
          dependencies: expect.arrayContaining([
            expect.objectContaining({ reference: expect.objectContaining({ name: "state" }) }),
          ]),
        }),
      );
      await expectCanonicalRoundTrip(sources);
    },
  );

  // #1036: lifted-node admission walks a literal value containing JSX leaf by leaf, so the
  // canonical ledger must hold each nested callable, not only the literal as a whole.
  test.each([
    'columns={[{ key: "a", cell: (row) => <span>{row.a + offset()}</span> }]}',
    'column={{ key: "a", cell: (row) => <span>{row.a + offset()}</span> }}',
    "cells={[(row) => <span>{row.a + offset()}</span>]}",
  ])("admits callables nested in a literal prop value: %s", async (attribute) => {
    const sources = oneFile(`
      import { createSignal } from "solid-js";
      function Grid(props: { columns?: unknown; column?: unknown; cells?: unknown }) { return <div />; }
      export function App() {
        const [offset] = createSignal(1);
        return <Grid ${attribute} />;
      }
    `);
    const derived = await deriveProject(sources);
    expect([...derived.files[0]!.module.admittedClosures.values()]).toContainEqual(
      expect.objectContaining({
        occurrence: expect.objectContaining({ role: "callable" }),
        disposition: "retained-compiled",
        dependencies: expect.arrayContaining([
          expect.objectContaining({ reference: expect.objectContaining({ name: "offset" }) }),
        ]),
      }),
    );
    await expectCanonicalRoundTrip(sources);
  });

  test("records only exact reached named callables as immutable admission rows", async () => {
    const source = [
      'import { Errored, For } from "solid-js";',
      "export function App() {",
      "  function used() { return undefined; }",
      "  const arrowHandler = () => undefined;",
      "  function renderError() { return <main>failed</main>; }",
      "  function unused() { return undefined; }",
      "  function shadowed() { return <main>outer</main>; }",
      "  return <>",
      "    <button onClick={used} onFocus={arrowHandler}>Save</button>",
      "    <Errored fallback={renderError}><main>ready</main></Errored>",
      "    <For each={[renderError]}>{(shadowed) => <Errored fallback={shadowed}><main>nested</main></Errored>}</For>",
      "  </>;",
      "}",
      "",
    ].join("\n");
    const derived = await deriveProject(oneFile(source));
    const module = derived.files[0]!.module;
    const owner = module.componentNodes.get("App")!.nf;
    const callableNames = [...module.admittedClosures.values()]
      .filter(
        (row) => row.occurrence.role === "callable" && row.occurrence.owner.localName === "App",
      )
      .map((row) => occurrenceNode(owner, row.occurrence.occurrencePath).atoms[0]);

    expect(callableNames).toContain("used");
    expect(callableNames).toContain("renderError");
    expect(callableNames).not.toContain("unused");
    expect(callableNames).not.toContain("shadowed");
    expect(
      [...module.admittedClosures.values()].some(
        (row) =>
          row.occurrence.role === "callable" &&
          occurrenceNode(owner, row.occurrence.occurrencePath).kind === "Arrow",
      ),
    ).toBe(true);
    expect(Object.isFrozen([...module.admittedClosures.values()][0])).toBe(true);
  });

  test("agrees across source, derive, and wire for a Router invoker under a template", async () => {
    const sources = oneFile(
      [
        'import { action, useAction } from "@solidjs/router";',
        'import { For } from "solid-js";',
        "export const save = action(async (value: string) => value);",
        "export function App(props: { items: string[] }) {",
        "  const invoke = useAction(save);",
        "  return <For each={props.items}>{(item) => <button onClick={invoke}>{item}</button>}</For>;",
        "}",
        "",
      ].join("\n"),
    );
    const derived = await deriveProject(sources);
    const module = derived.files[0]!.module;
    const rows = [...module.admittedClosures.values()];
    expect(
      rows.some(
        (row) =>
          row.occurrence.role === "callable" &&
          row.dependencies.some((dependency) => dependency.reference.name === "invoke"),
      ),
    ).toBe(true);
    expect(
      rows.some(
        (row) =>
          row.occurrence.role === "read" &&
          row.dependencies.some((dependency) => dependency.reference.name === "item"),
      ),
    ).toBe(true);
    const wire = derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    }));
    await expect(admitWireProject(wire, "wire")).resolves.toBeTruthy();
  });

  test("admits inline submission clear/retry and conserves their exact action root", async () => {
    const sources = retainedClosureManagedSources();
    const derived = await deriveProject(sources, {
      routing: undefined,
      artifactPins: HANDLER_AUTHORING_PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    const submissions = witness.actionUses.find((use) => use.kind === "submissions")!;
    const operations = witness.actionUses.filter((use) => use.kind === "submission-operation");

    expect(operations.map((use) => use.operation).sort()).toEqual(["clear", "retry"]);
    expect(
      operations.map((use) => ({
        root: use.actionRootId,
        submissions: use.submissionsUseSiteId,
      })),
    ).toEqual([
      { root: submissions.actionRootId, submissions: submissions.actionUseSiteId },
      { root: submissions.actionRootId, submissions: submissions.actionUseSiteId },
    ]);
    expect(
      printProject({
        files: derived.files.map((file) => ({ ...file, nf: file.module.nf })),
        autofixCount: derived.autofixCount,
        rewrites: derived.rewrites,
        classDegrades: [],
      }).find((file) => file.path === "src/App.tsx")?.text,
    ).toContain("submissions.at(-1)?.clear()");
  });

  test("admits a named cleanup over a call-produced value", async () => {
    const derived = await deriveProject(oneFile(RETAINED_CLOSURE_NAMED_CLEANUP_SOURCE));
    const canonical = printProject({
      files: derived.files.map((file) => ({ ...file, nf: file.module.nf })),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    })[0]!.text;

    expect(canonical).toContain("const unsubscribe = subscribe(read);");
    expect(canonical).toContain("function dispose()");
    expect(canonical).toContain("unsubscribe();");
  });

  test("admits a general named factory-result handler", async () => {
    const derived = await deriveProject(oneFile(RETAINED_CLOSURE_FACTORY_RESULT_SOURCE));
    const module = derived.files[0]!.module;
    const canonical = printProject({
      files: derived.files.map((file) => ({ ...file, nf: file.module.nf })),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    })[0]!.text;

    expect(canonical).toContain("const handler = makeHandler();");
    expect(canonical).toContain("onClick={handler}");
    expect(
      [...module.admittedClosures.values()]
        .filter(
          (row) =>
            row.occurrence.role === "callable" && row.occurrence.owner.localName === "makeHandler",
        )
        .map((row) => row.occurrence.occurrencePath),
    ).toEqual([[], [2, 0, 0]]);
    expect(
      occurrenceNode(
        module.fnNodes.get("src/App.tsx#makeHandler") ?? module.fnNodes.get("makeHandler")!,
        [2, 0, 0],
      ).kind,
    ).toBe("Arrow");
    const reconstructed = deriveRetainedCallableFacts({
      files: derived.files.map((file) => ({
        path: file.path,
        module: file.module.nf,
        imports: file.imports,
      })),
    });
    expect(reconstructed.status).toBe("admitted");
    if (reconstructed.status !== "admitted") return;
    expect(
      [...reconstructed.admittedCallableOccurrences.values()]
        .filter((fact) => fact.occurrence.owner.localName === "makeHandler")
        .map((fact) => fact.occurrence.occurrencePath),
    ).toEqual([[], [2, 0, 0]]);
  });

  test("does not admit a returned callable from an ordinary void-invoked factory", async () => {
    const source = [
      "function makeHandler(): () => void {",
      "  return () => undefined;",
      "}",
      "export function App() {",
      "  const handler = makeHandler();",
      "  void handler();",
      "  return <div />;",
      "}",
      "",
    ].join("\n");

    const module = (await deriveProject(oneFile(source))).files[0]!.module;
    expect(
      [...module.admittedClosures.values()]
        .filter(
          (row) =>
            row.occurrence.role === "callable" && row.occurrence.owner.localName === "makeHandler",
        )
        .map((row) => row.occurrence.occurrencePath),
    ).toEqual([]);
  });

  test("admits an inline handler over a nested block local", async () => {
    const derived = await deriveProject(oneFile(RETAINED_CLOSURE_NESTED_INLINE_SOURCE));
    const canonical = printProject({
      files: derived.files.map((file) => ({ ...file, nf: file.module.nf })),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    })[0]!.text;

    expect(canonical).toContain('const local = { value: "nested" };');
    expect(canonical).toContain("onClick={() => local.value}");
  });

  test("admits a nested named handler with its exact lexical local", async () => {
    const derived = await deriveProject(oneFile(RETAINED_CLOSURE_NESTED_NAMED_SOURCE));
    const canonical = printProject({
      files: derived.files.map((file) => ({ ...file, nf: file.module.nf })),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    })[0]!.text;

    expect(canonical).toContain('const local = { value: "nested" };');
    expect(canonical).toContain("function handler()");
    expect(canonical).toContain("onClick={handler}");
    await expect(canonicalWire(RETAINED_CLOSURE_NESTED_NAMED_SOURCE)).resolves.toBeTruthy();
  });

  test("admits a module-local call result in an inline handler", async () => {
    const derived = await deriveProject(oneFile(RETAINED_CLOSURE_MODULE_LOCAL_SOURCE));
    const canonical = printProject({
      files: derived.files.map((file) => ({ ...file, nf: file.module.nf })),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    })[0]!.text;

    expect(canonical).toContain("const handle = makeHandle();");
    expect(canonical).toContain("onClick={() => handle.value}");
    await expect(canonicalWire(RETAINED_CLOSURE_MODULE_LOCAL_SOURCE)).resolves.toBeTruthy();
  });

  test("admits a local written in a read position and in a handler", async () => {
    await expect(deriveProject(oneFile(RETAINED_CLOSURE_READ_WRITE_SOURCE))).resolves.toBeTruthy();
    await expect(
      deriveProject(oneFile(RETAINED_CLOSURE_HANDLER_WRITE_SOURCE)),
    ).resolves.toBeTruthy();
    await expect(canonicalWire(RETAINED_CLOSURE_READ_WRITE_SOURCE)).resolves.toBeTruthy();
    await expect(canonicalWire(RETAINED_CLOSURE_HANDLER_WRITE_SOURCE)).resolves.toBeTruthy();
  });

  test("admits factory results without executing their initializer", async () => {
    const source = [
      "function makeHandler(): () => void {",
      '  throw new Error("initializer executed during admission");',
      "}",
      "const handler = makeHandler();",
      "const root = <button onClick={handler}>Save</button>;",
      "",
    ].join("\n");

    const derived = await deriveProject(oneFile(source));
    const module = derived.files[0]!.module;

    expect([...module.admittedClosures.values()]).toContainEqual(
      expect.objectContaining({
        status: "admitted",
        disposition: "retained-compiled",
        dependencies: expect.arrayContaining([
          expect.objectContaining({ reference: expect.objectContaining({ name: "handler" }) }),
        ]),
      }),
    );
    expect(module.bindings).toEqual([]);
    await expect(canonicalWire(source)).resolves.toBeTruthy();
  });

  test("retains a top-level const-arrow target without a dangling derived binding", async () => {
    const source = [
      "const handler = () => undefined;",
      "const root = <button onClick={handler}>Save</button>;",
      "",
    ].join("\n");
    const derived = await deriveProject(oneFile(source));
    const module = derived.files[0]!.module;

    expect([...module.admittedClosures.values()]).toContainEqual(
      expect.objectContaining({
        status: "admitted",
        disposition: "retained-compiled",
        occurrence: expect.objectContaining({ role: "callable" }),
      }),
    );
    expect([...module.admittedClosures.values()]).toContainEqual(
      expect.objectContaining({
        status: "admitted",
        disposition: "retained-compiled",
        dependencies: expect.arrayContaining([
          expect.objectContaining({ reference: expect.objectContaining({ name: "handler" }) }),
        ]),
      }),
    );
    expect(module.bindings).toEqual([]);
    await expect(canonicalWire(source)).resolves.toBeTruthy();
  });

  test.each([
    ["named cleanup", oneFile(RETAINED_CLOSURE_NAMED_CLEANUP_SOURCE)],
    ["factory result", oneFile(RETAINED_CLOSURE_FACTORY_RESULT_SOURCE)],
    ["nested inline shadow", oneFile(RETAINED_CLOSURE_NESTED_INLINE_SOURCE)],
    ["nested named shadow", oneFile(RETAINED_CLOSURE_NESTED_NAMED_SOURCE)],
    ["module call result", oneFile(RETAINED_CLOSURE_MODULE_LOCAL_SOURCE)],
  ] as const)(
    "preserves %s through complete-project print/parse and wire admission",
    async (_name, sources) => {
      await expectCanonicalRoundTrip(sources);
    },
  );
});
