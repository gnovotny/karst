/**
 * Control-flow derivation proofs. Fixtures:
 * `packages/nf-transform/test/fixtures/cc3/`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "vitest";
import type { NormNode } from "@karst/nf-core";

import { derive } from "../src/module";
import {
  checkPlatformControlTier0,
  checkResolvedTier0,
  deriveProject,
  resolveComponentTag,
} from "../src/project-derive";

const CC3 = join(__dirname, "..", "..", "nf-transform", "test", "fixtures", "cc3");
const MAIN = "app/main.tsx";

function findTag(node: NormNode, tag: string): NormNode | undefined {
  if (node.kind === "Element" && node.atoms[0] === tag) return node;
  for (const child of node.children) {
    const found = findTag(child, tag);
    if (found !== undefined) return found;
  }
  return undefined;
}

describe("control-flow derivation", () => {
  describe("Show/For resolve as platform kinds in the ladder", () => {
    test("Show resolves to the platform control", async () => {
      // A project binding named `Show` refuses at normalization (KST_RESERVED_BINDING_NAME), so the tag has no
      // other binding to resolve to.
      const project = await deriveProject([
        { path: MAIN, source: `const root = <Text>x</Text>;\n` },
      ]);
      expect(resolveComponentTag(project, MAIN, "Show")).toEqual({
        kind: "platform",
      });
    });

    test("a template-bearing source derives a module — the NF carries no hidden lifted declarations (span alignment, KST_MALFORMED_WIRE_INPUT regression)", async () => {
      const source = readFileSync(join(CC3, "for-entities", "app", "main.tsx"), "utf8");
      const module = await derive(source);
      // A template is never a hoisted statement — componentNodes carries only the
      // authored definition.
      expect([...module.componentNodes.keys()]).toEqual(["TaskCard"]);
    });

    test("minimal For.fallback projects at Tier-0 without the historical opaque occurrence throw", async () => {
      // The historical TODO candidates reached uncoded catalog Tier-0 occurrence
      // refusals. This isolation uses only installed For.fallback plus ordinary
      // each/template slots; it does not reproduce those opaque throws.
      const source = [
        'import { createMemo, For } from "solid-js";',
        "export function App(props: {}) {",
        "  const items = createMemo(() => []);",
        '  return <For each={items()} fallback={<span id="empty">none</span>}>{(item) => <span>{item}</span>}</For>;',
        "}",
        "",
      ].join("\n");
      const project = await deriveProject([{ path: MAIN, source }]);
      const file = project.files.find((entry) => entry.path === MAIN);
      expect(file).toBeDefined();
      const element = findTag(file!.module.nf, "For");
      expect(element).toBeDefined();
      // Without the Element NF context the platform rung fails closed.
      expect(checkResolvedTier0({ kind: "platform" }, "For")).toEqual({
        ok: false,
        unknownComponent: "For",
      });
      const result = checkPlatformControlTier0("For", {
        project,
        filePath: MAIN,
        element: element!,
      });
      expect(result).toEqual({ ok: true });
    });

    test("retained compiled Show.when is admitted without inventing a lift identity", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: [
            'import { createSignal, Show } from "solid-js";',
            "export function App() {",
            '  const [mode, setMode] = createSignal("x");',
            '  return <Show when={mode() === "x"}><span>ok</span></Show>;',
            "}",
            "",
          ].join("\n"),
        },
      ]);
      const original = project.files[0]!;
      const element = findTag(original.module.nf, "Show")!;
      const when = element.children[0]!.children.find(
        (child) => child.kind === "Attr" && child.atoms[0] === "when",
      )!.children[0]!;
      const lifts = new Map(original.module.liftedByContentId);
      lifts.delete(when);
      const retained = new Set([when]);
      const retainedProject = {
        ...project,
        files: project.files.map((file) =>
          file.path === MAIN
            ? {
                ...file,
                module: {
                  ...file.module,
                  liftedByContentId: lifts,
                  retainedCompiledExpressions: retained,
                },
              }
            : file,
        ),
      };

      expect(
        checkPlatformControlTier0("Show", {
          project: retainedProject,
          filePath: MAIN,
          element,
          retainedCompiledExpressions: retained,
        }),
      ).toEqual({ ok: true });
      expect(retainedProject.files[0]!.module.liftedByContentId.has(when)).toBe(false);
    });

    test("an ordinary For attribute defers to the checker", async () => {
      const source = [
        'import { createMemo, For } from "solid-js";',
        "export function App(props: {}) {",
        "  const items = createMemo(() => []);",
        "  return <For each={items()} bogus={items()}>{(item) => <span>{item}</span>}</For>;",
        "}",
        "",
      ].join("\n");
      const project = await deriveProject([{ path: MAIN, source }]);
      const element = findTag(project.files.find((entry) => entry.path === MAIN)!.module.nf, "For");
      const result = checkPlatformControlTier0("For", {
        project,
        filePath: MAIN,
        element: element!,
      });
      expect(result).toEqual({ ok: true });
    });

    test("the platform rung is closed to Show/For — other tags keep their earlier rungs", async () => {
      const project = await deriveProject([
        { path: MAIN, source: `const root = <Text>x</Text>;\n` },
      ]);
      expect(resolveComponentTag(project, MAIN, "div")).toEqual({ kind: "intrinsic" });
      expect(resolveComponentTag(project, MAIN, "Stray")).toEqual({ kind: "unknown" });
    });
  });

  test("the when node keeps its exact retained occurrence instead of a memo identity", async () => {
    const source = `import { createSignal, Show } from "solid-js";

const [mode, setMode] = createSignal("x");
export function App() {
  return <Show when={mode() === "x"}><Text id="on">on</Text></Show>;
}
`;
    const module = await derive(source);
    expect([...module.liftedNodes.values()].filter((n) => n.kind === "memo")).toEqual([]);

    // The when-slot node is the exact occurrence retained by the compiled
    // module and consumed by Tier-0 without a projected value.
    const findWhen = (n: (typeof module)["nf"]): (typeof module)["nf"] | undefined => {
      if (n.kind === "Attr" && n.atoms[0] === "when") return n.children[0];
      for (const child of n.children) {
        const hit = findWhen(child);
        if (hit) return hit;
      }
      return undefined;
    };
    const whenNode = findWhen(module.nf);
    expect(whenNode).toBeDefined();
    expect(whenNode!.kind).toBe("Binary");
    expect(module.liftedByContentId.has(whenNode!)).toBe(false);
    expect(module.retainedCompiledExpressions?.has(whenNode!)).toBe(true);
  });

  test("retained inline handlers and reads do not acquire shared projected identities", async () => {
    const source = `import { createSignal, Show } from "solid-js";

const [editing, setEditing] = createSignal(false);
export function App() {
  return (
    <Show when={!editing()}>
      <Text id="on" onTap={() => setEditing(true)}>on</Text>
    </Show>
  );
}
`;
    const module = await derive(source);
    expect([...module.liftedNodes.values()]).toEqual([]);
    expect([...module.liftedByContentId]).toEqual([]);
    expect([...(module.retainedCompiledExpressions ?? [])].map((node) => node.kind).sort()).toEqual(
      ["Arrow", "Unary"],
    );
  });

  describe("native getter read projection", () => {
    async function showWhen(
      files: readonly { readonly path: string; readonly source: string }[],
      filePath = MAIN,
    ) {
      const project = await deriveProject([...files]);
      const file = project.files.find((entry) => entry.path === filePath);
      const element = findTag(file!.module.nf, "Show");
      expect(element).toBeDefined();
      return checkPlatformControlTier0("Show", {
        project,
        filePath,
        element: element!,
      });
    }

    test("component-local renamed and namespace createSignal getters are readable", async () => {
      expect(
        await showWhen([
          {
            path: MAIN,
            source: [
              'import { createSignal as makeSignal, Show } from "solid-js";',
              "export function App() {",
              "  const [visible, setVisible] = makeSignal(false);",
              "  return <Show when={visible()}><span>ok</span></Show>;",
              "}",
              "",
            ].join("\n"),
          },
        ]),
      ).toEqual({ ok: true });
      expect(
        await showWhen([
          {
            path: MAIN,
            source: [
              'import { Show } from "solid-js";',
              'import * as Solid from "solid-js";',
              "export function App() {",
              "  const [visible, setVisible] = Solid.createSignal(false);",
              "  return <Show when={visible()}><span>ok</span></Show>;",
              "}",
              "",
            ].join("\n"),
          },
        ]),
      ).toEqual({ ok: true });
    });

    test("declaration-backed Show getter passed without invocation keeps its policy refusal", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: [
            'import { createSignal, Show } from "solid-js";',
            "export const [visible] = createSignal(false);",
            "export function App() { return <Show when={visible()}><span>ok</span></Show>; }",
          ].join("\n"),
        },
      ]);
      const element = findTag(project.files[0]!.module.nf, "Show")!;
      const when = element.children[0]!.children.find(
        (child) => child.kind === "Attr" && child.atoms[0] === "when",
      )!;
      const getter = when.children[0]!.children[0]!;
      const attrList = element.children[0]!;
      const bare = {
        ...element,
        children: element.children.map((wrapper) =>
          wrapper !== attrList
            ? wrapper
            : {
                ...attrList,
                children: attrList.children.map((child) =>
                  child === when ? { ...when, children: [getter] } : child,
                ),
              },
        ),
      };
      expect(checkPlatformControlTier0("Show", { project, filePath: MAIN, element: bare })).toEqual(
        {
          ok: false,
          issues: [{ kind: "type", path: ["when"], expected: "read", actual: "uninvoked-getter" }],
        },
      );
    });

    test("module and cross-file native getters, memos, optimistic tuples, and const aliases are readable", async () => {
      expect(
        await showWhen([
          {
            path: MAIN,
            source: [
              'import { createSignal, Show } from "solid-js";',
              "export const [visible, setVisible] = createSignal(false);",
              "export function App() {",
              "  return <Show when={visible()}><span>ok</span></Show>;",
              "}",
              "",
            ].join("\n"),
          },
        ]),
      ).toEqual({ ok: true });
      expect(
        await showWhen([
          {
            path: "app/state.tsx",
            source: [
              'import { createMemo } from "solid-js";',
              "export const visible = createMemo(() => true);",
              "",
            ].join("\n"),
          },
          {
            path: MAIN,
            source: [
              'import { Show } from "solid-js";',
              'import { visible } from "./state";',
              "export function App() {",
              "  return <Show when={visible()}><span>ok</span></Show>;",
              "}",
              "",
            ].join("\n"),
          },
        ]),
      ).toEqual({ ok: true });
      expect(
        await showWhen([
          {
            path: MAIN,
            source: [
              'import { createOptimistic, Show } from "solid-js";',
              "export function App() {",
              "  const [visible, setVisible] = createOptimistic(false);",
              "  return <Show when={visible()}><span>ok</span></Show>;",
              "}",
              "",
            ].join("\n"),
          },
        ]),
      ).toEqual({ ok: true });
      expect(
        await showWhen([
          {
            path: MAIN,
            source: [
              'import { createSignal, Show } from "solid-js";',
              "const make = createSignal;",
              "export function App() {",
              "  const [visible, setVisible] = make(false);",
              "  return <Show when={visible()}><span>ok</span></Show>;",
              "}",
              "",
            ].join("\n"),
          },
        ]),
      ).toEqual({ ok: true });
    });

    test("cross-file helper defaults use each owner module's import authority", async () => {
      const main = (extraImport = "") => ({
        path: MAIN,
        source: [
          'import { visible } from "./state";',
          extraImport,
          "export function App() {",
          "  return <button onClick={() => visible()}>ok</button>;",
          "}",
          "",
        ]
          .filter((line) => line.length > 0)
          .join("\n"),
      });
      const state = (extraImport = "") => ({
        path: "app/state.tsx",
        source: [
          'import { createMemo } from "solid-js";',
          extraImport,
          "function factory(make = createMemo) { return make; }",
          "export const visible = factory(undefined)(() => true);",
          "",
        ]
          .filter((line) => line.length > 0)
          .join("\n"),
      });

      const project = await deriveProject([state(), main()]);
      const mainFile = project.files.find((file) => file.path === MAIN);
      expect([...mainFile!.module.liftedNodes.values()]).toEqual([]);
      expect(
        [...(mainFile!.module.retainedCompiledExpressions ?? [])].some(
          (node) => node.kind === "Arrow",
        ),
      ).toBe(true);
      await expect(
        deriveProject([state(), main('import { value as undefined } from "foreign-values";')]),
      ).resolves.toBeDefined();
      await expect(
        deriveProject([state('import { value as undefined } from "foreign-values";'), main()]),
      ).resolves.toBeDefined();
      await expect(
        deriveProject([
          {
            path: "app/value.ts",
            source: "export const value = 1;\n",
          },
          state('import { value as undefined } from "./value";'),
          main(),
        ]),
      ).resolves.toBeDefined();
    });

    test("generic zero-runtime-argument getters remain readable", async () => {
      expect(
        await showWhen([
          {
            path: MAIN,
            source: [
              'import { createMemo, Show } from "solid-js";',
              "export function App() {",
              "  const visible = createMemo<boolean>(() => true);",
              "  return <Show when={visible<boolean>()}><span>ok</span></Show>;",
              "}",
              "",
            ].join("\n"),
          },
        ]),
      ).toEqual({ ok: true });
    });

    test("local and parameter-shadowed createSignal lookalikes are ordinary component reads", async () => {
      const localFiles = [
        {
          path: MAIN,
          source: [
            'import { Show } from "solid-js";',
            "function createSignal(init: boolean) {",
            "  return [() => init, (_value: boolean) => {}] as const;",
            "}",
            "export function App() {",
            "  const [visible, setVisible] = createSignal(false);",
            "  return <Show when={visible()}><span>ok</span></Show>;",
            "}",
            "",
          ].join("\n"),
        },
      ];
      expect(await showWhen(localFiles)).toEqual({ ok: true });
      const shadowedFiles = [
        {
          path: MAIN,
          source: [
            'import { createSignal, Show } from "solid-js";',
            "export function App(",
            "  createSignal: (init: boolean) => [() => boolean, (value: boolean) => void],",
            ") {",
            "  const [visible, setVisible] = createSignal(false);",
            "  return <Show when={visible()}><span>ok</span></Show>;",
            "}",
            "",
          ].join("\n"),
        },
      ];
      expect(await showWhen(shadowedFiles)).toEqual({ ok: true });
    });

    test("a module-scope Show takes a createSignal lookalike's read as an ordinary value", async () => {
      await expect(
        deriveProject([
          {
            path: MAIN,
            source: [
              'import { Show } from "solid-js";',
              "function createSignal(init: boolean) {",
              "  return [() => init, (_value: boolean) => {}] as const;",
              "}",
              "const [visible, setVisible] = createSignal(false);",
              "const root = <Show when={visible()}><span>ok</span></Show>;",
            ].join("\n"),
          },
        ]),
      ).resolves.toBeDefined();
    });
  });
});
