// @vitest-environment jsdom
import { createRequire } from "node:module";
import { render } from "../../solid-kernel/web/web.js";
import * as web from "../../solid-kernel/web/web.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Program } from "../src/exports/programs/index.js";
import * as exports from "../src/exports/programs/index.js";
const PROVIDER = Symbol.for("karst.programs.provider.v7");
const slot = globalThis as Record<PropertyKey, unknown>;
afterEach(() => {
  delete slot[PROVIDER];
  document.body.replaceChildren();
});

describe("karst/programs revision 6", () => {
  test("exports the mount", () => {
    expect(Object.keys(exports)).toEqual(["Program"]);
  });
  test.each([{ name: "dashboard" }, { name: " " }, { id: "dashboard" }])(
    "renders fallback without a provider: %j",
    (props) => {
      const dispose = render(
        () =>
          Program({
            ...props,
            fallback: Object.assign(document.createElement("i"), { textContent: "wait" }),
          }),
        document.body,
      );
      expect(document.body.innerHTML).toBe("<i>wait</i>");
      dispose();
    },
  );
  test.each([{}, { name: "x", id: "y" }, { name: "" }, { name: "é".repeat(65) }])(
    "rejects invalid addressing: %j",
    (props) => {
      expect(() => Program(props as never)).toThrow(TypeError);
    },
  );
  const ask = {
    kind: "program" as const,
    questionId: "q1",
    runId: "mgr1_1",
    programId: "form-1",
    placement: "dialog" as const,
    closed: () => false,
  };
  test("delegates a question mount with only fallback and onStatus, rendering fallback without a provider", () => {
    const seen: unknown[] = [];
    const props = { question: ask, onStatus: () => {} };
    slot[PROVIDER] = {
      revision: 7,
      Program: (value: unknown) => {
        seen.push(value);
        return null;
      },
    };
    const dispose = render(() => Program(props), document.body);
    expect(seen).toEqual([props]);
    dispose();
    // A classifier question (revision 6) has no program; the provider renders it the same way.
    const classifier = {
      question: {
        kind: "classifier" as const,
        questionId: "classifier_1",
        runId: "mgr1_1",
        placement: "chat" as const,
        closed: () => false,
      },
    };
    const disposeClassifier = render(() => Program(classifier), document.body);
    expect(seen).toEqual([props, classifier]);
    disposeClassifier();
    delete slot[PROVIDER];
    const fallback = Object.assign(document.createElement("i"), { textContent: "wait" });
    const disposeFallback = render(() => Program({ question: ask, fallback }), document.body);
    expect(document.body.innerHTML).toBe("<i>wait</i>");
    disposeFallback();
  });
  test.each([
    { name: "x" },
    { id: "x" },
    { entry: "e" },
    { props: {} },
    { repair: false },
    { ref: () => {} },
  ])("rejects a question mount with %j", (extra) => {
    expect(() => Program({ question: ask, ...extra } as never)).toThrow(TypeError);
  });
  test("delegates the same props and ignores old provider revisions", () => {
    const seen: unknown[] = [];
    const props = { name: "dashboard" };
    slot[PROVIDER] = {
      revision: 7,
      Program: (value: unknown) => {
        seen.push(value);
        return null;
      },
    };
    const dispose = render(() => Program(props), document.body);
    expect(seen).toEqual([props]);
    dispose();
    slot[PROVIDER] = {
      revision: 5,
      Program: () => {
        throw new Error("old provider");
      },
    };
    Program(props);
  });
});

test("installed Solid compiler passes a component ref to the provider as props.ref", () => {
  const require = createRequire(import.meta.url);
  const callback = vi.fn();
  const seen: unknown[] = [];
  slot[PROVIDER] = {
    revision: 7,
    Program: (props: { ref?: unknown }) => {
      seen.push(props.ref);
      return null;
    },
  };
  const { transformSync } = require("@babel/core") as {
    transformSync(source: string, options: unknown): { code: string };
  };
  const { applyRef } = web as unknown as {
    applyRef: (fn: (value: unknown) => void, value: unknown) => void;
  };
  const emitted = transformSync('<Program name="dashboard" ref={callback} />', {
    babelrc: false,
    configFile: false,
    plugins: [[require("@solidjs/babel-plugin"), { generate: "dom", hydratable: true }]],
  })!.code!;
  const body = emitted.replace(/^import .*;$/gm, "");
  new Function("Program", "callback", "_$createComponent", "_$applyRef", body)(
    Program,
    callback,
    (component: (props: unknown) => unknown, props: unknown) => component(props),
    applyRef,
  );
  expect(seen).toHaveLength(1);
  const handle = { generate() {} };
  (seen[0] as (value: unknown) => void)(handle);
  expect(callback).toHaveBeenCalledWith(handle);
});
