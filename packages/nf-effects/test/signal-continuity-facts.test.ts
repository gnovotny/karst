/**
 * Signal continuity facts per top-level definition.
 *
 * `childrenReadOnce` is a claim the runtime acts on before a signal's
 * first read, so every case that is not proven must come back `false`. The
 * read-twice `Card` is the control: a mutation that marks a
 * read-twice receiver single-shot has to fail here.
 */
import type { NormNode } from "@karst/nf-core";
import { expect, test } from "vitest";

import { analyzeSignalContinuityFacts } from "../src/index";
import { normalizeTestSource } from "./fixtures/normalize-test-source";

const SYNTHETIC_FOREIGN_LOCALS = ["children", "log", "onMount", "splitProps", "use"] as const;

async function nf(source: string): Promise<NormNode> {
  return normalizeTestSource(source, SYNTHETIC_FOREIGN_LOCALS);
}

async function childrenReadOnceOf(name: string, source: string): Promise<boolean | undefined> {
  return analyzeSignalContinuityFacts(await nf(source))[name]?.childrenReadOnce;
}

test("childrenReadOnce proves a single direct `{props.children}` child", async () => {
  expect(
    await childrenReadOnceOf(
      "Card",
      `export function Card(props: { children: unknown }) {
         return <div class="card">{props.children}</div>;
       }`,
    ),
  ).toBe(true);
});

test("childrenReadOnce proves the read under a fragment and under native control flow", async () => {
  expect(
    await childrenReadOnceOf(
      "Card",
      `export function Card(props: { children: unknown }) {
         return <><span>head</span>{props.children}</>;
       }`,
    ),
  ).toBe(true);
  expect(
    await childrenReadOnceOf(
      "Card",
      `export function Card(props: { children: unknown; on: boolean }) {
         return <div><Show when={props.on}>{props.children}</Show></div>;
       }`,
    ),
  ).toBe(true);
});

/**
 * The read-twice control. Two syntactic occurrences are two reads whatever the branches
 * say; the analysis never argues that only one of them can run.
 */
test("childrenReadOnce refuses a receiver that reads `props.children` twice", async () => {
  expect(
    await childrenReadOnceOf(
      "Card",
      `export function Card(props: { children: unknown }) {
         return <div>{props.children}<span>{props.children}</span></div>;
       }`,
    ),
  ).toBe(false);
  expect(
    await childrenReadOnceOf(
      "Card",
      `export function Card(props: { children: unknown; on: boolean }) {
         return <div><Show when={props.on}>{props.children}</Show>{props.children}</div>;
       }`,
    ),
  ).toBe(false);
});

test("childrenReadOnce refuses a read that is not a direct JSX child", async () => {
  const cases: Readonly<Record<string, string>> = {
    "attribute value": `export function Card(props: { children: unknown }) {
         return <div title={props.children}>x</div>;
       }`,
    "nested callback": `import { onMount } from "solid-js";
       export function Card(props: { children: unknown }) {
         onMount(() => { log(props.children); });
         return <div>x</div>;
       }`,
    "render prop arrow": `export function Card(props: { children: unknown; rows: string[] }) {
         return <For each={props.rows}>{(row) => <div>{props.children}</div>}</For>;
       }`,
    "children() helper": `import { children } from "solid-js";
       export function Card(props: { children: unknown }) {
         const resolved = children(() => props.children);
         return <div>{resolved()}</div>;
       }`,
    "authored helper in the body": `export function Card(props: { children: unknown }) {
         function inner() { return props.children; }
         return <div>{inner()}</div>;
       }`,
    "forwarded to another component": `export function Card(props: { children: unknown }) {
         return <Other>{props.children}</Other>;
       }
       export function Other(props: { children: unknown }) {
         return <span>{props.children}</span>;
       }`,
  };
  for (const [label, source] of Object.entries(cases)) {
    expect(await childrenReadOnceOf("Card", source), label).toBe(false);
  }
});

test("childrenReadOnce refuses a component whose `props` escapes", async () => {
  const cases: Readonly<Record<string, string>> = {
    aliased: `export function Card(props: { children: unknown }) {
         const p = props;
         return <div>{p.children}</div>;
       }`,
    "passed to a call": `import { use } from "pkg";
       export function Card(props: { children: unknown }) {
         use(props);
         return <div>{props.children}</div>;
       }`,
    "object spread": `export function Card(props: { children: unknown }) {
         const copy = { ...props };
         return <div>{props.children}</div>;
       }`,
    splitProps: `import { splitProps } from "solid-js";
       export function Card(props: { children: unknown }) {
         const [own, rest] = splitProps(props, ["children"]);
         return <div>{props.children}</div>;
       }`,
    "destructured in the body": `export function Card(props: { children: unknown }) {
         const { children } = props;
         return <div>{children}</div>;
       }`,
    returned: `export function Card(props: { children: unknown }) {
         if (true) { return props; }
         return <div>{props.children}</div>;
       }`,
  };
  for (const [label, source] of Object.entries(cases)) {
    expect(await childrenReadOnceOf("Card", source), label).toBe(false);
  }
});

test("childrenReadOnce refuses destructured and zero-parameter component parameters", async () => {
  expect(
    await childrenReadOnceOf(
      "Card",
      `export function Card({ children }: { children: unknown }) {
         return <div>{children}</div>;
       }`,
    ),
  ).toBe(false);
  expect(await childrenReadOnceOf("Card", `export function Card() { return <div>x</div>; }`)).toBe(
    false,
  );
});

test("childrenReadOnce refuses zero reads and non-component definitions", async () => {
  expect(
    await childrenReadOnceOf(
      "Card",
      `export function Card(props: { children: unknown }) {
         return <div>plain</div>;
       }`,
    ),
  ).toBe(false);
  expect(
    await childrenReadOnceOf("helper", `export function helper(a: number) { return a + 1; }`),
  ).toBe(false);
});

test("every top-level component and function gets an entry", async () => {
  const facts = analyzeSignalContinuityFacts(
    await nf(
      `export function Card(props: { children: unknown }) {
         return <div>{props.children}</div>;
       }
       export function helper(a: number) { return a + 1; }
       export const Panel = (props: { children: unknown }) => <div>{props.children}</div>;
       export const twice = (a: number) => a * 2;
       export const value = 1;`,
    ),
  );
  // Arrow components and `const` arrows are definitions too; a plain value is not.
  expect(Object.keys(facts).sort()).toEqual(["Card", "Panel", "helper", "twice"]);
  expect(facts.Card).toEqual({ childrenReadOnce: true });
  expect(facts.Panel).toEqual({ childrenReadOnce: true });
  expect(facts.helper).toEqual({ childrenReadOnce: false });
  expect(facts.twice).toEqual({ childrenReadOnce: false });
});
