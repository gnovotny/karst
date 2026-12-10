/**
 * Paired derive acceptance for every adversarial normalizer hardening: each
 * fail-closed input has a neighboring source that must still normalize.
 */
import { describe, expect, test } from "vitest";

import { derive } from "../src/module";
const deriveCleanly = async (source: string) => {
  await expect(derive(source)).resolves.toBeTruthy();
};

describe("component-gate-legit: paired derive acceptance after adversarial hardening", () => {
  test("component body may free-ref a module createSignal(not a ctx alias)", async () => {
    await deriveCleanly(
      `import { createMemo, createSignal } from "solid-js";
const [count, setCount] = createSignal(0);\n` +
        `export function Card(props: { label: string }) {\n` +
        `  const doubled = createMemo(() => count() * 2);\n` +
        `  return <Text value={doubled} />;\n` +
        `}\n`,
    );
  });

  test("client handler Ident to a pure (no-ctx) function derives", async () => {
    await deriveCleanly(
      `function doSave() { return; }\n` +
        `export function Card(props: { onSave: () => void }) {\n` +
        `  return <Text>x</Text>;\n` +
        `}\n` +
        `const root = <Card onSave={doSave} />;\n`,
    );
  });

  test("in-body pure (no-ctx) handler on custom component derives", async () => {
    await deriveCleanly(
      `function pureLocalHandler() { return; }\n` +
        `export function Card(props: { onSave: () => void }) {\n` +
        `  return <Text>x</Text>;\n` +
        `}\n` +
        `export function Outer(props: { label: string }) {\n` +
        `  return <Card onSave={pureLocalHandler} />;\n` +
        `}\n`,
    );
  });

  test("component body may return ordinary elements without machinery attrs", async () => {
    await deriveCleanly(
      `export function Card(props: { label: string }) {\n` +
        `  return <div><Text id="t">{props.label}</Text></div>;\n` +
        `}\n`,
    );
  });

  test("custom-component prop legitimately named use/grant/sensor derives", async () => {
    // The machinery-smuggle attr refuse must not fire on custom-component
    // instances whose props contract declares that name (once over-refused).
    //
    // Exact adversarial input uses prop `use`. Derive must not throw.
    // The retained proof is the normalizer/derive boundary; final admission is
    // exercised by the final preparer suites.
    const withUse =
      `export function Widget(props: { use: string }) {\n` +
      `  return <Text>{props.use}</Text>;\n` +
      `}\n` +
      `export function Host(props: { label: string }) {\n` +
      `  return <Widget use="handle" />;\n` +
      `}\n`;
    const m = await derive(withUse);
    expect(m.componentNodes.has("Widget")).toBe(true);
    expect(m.componentNodes.has("Host")).toBe(true);

    await deriveCleanly(
      `export function Widget(props: { grant: string }) {\n` +
        `  return <Text>{props.grant}</Text>;\n` +
        `}\n` +
        `export function Host(props: { label: string }) {\n` +
        `  return <Widget grant="handle" />;\n` +
        `}\n`,
    );
  });

  test('non-blocked index key props["label"] derives', async () => {
    await deriveCleanly(
      `import { createMemo } from "solid-js";\n` +
        `export function Card(props: { label: string }) {\n` +
        `  const x = createMemo(() => props["label"]);\n` +
        `  return <Text value={x} />;\n` +
        `}\n`,
    );
  });

  test("ordinary binding names (not __t_/__h_/__m_) derive", async () => {
    await deriveCleanly(`import { createSignal } from "solid-js";
const [draft, setDraft] = createSignal("");\nexport function keep() { return draft(); }\n`);
  });

  test("component children parameter derives with nested children", async () => {
    await deriveCleanly(
      `export function Panel(props: { title: string; children?: Children }) {\n` +
        `  return <Text>{props.title}</Text>;\n` +
        `}\n` +
        `const root = <Panel title="a"><Text id="t">kid</Text></Panel>;\n`,
    );
  });

  test("derive of a clean component does not throw ComponentGateError", async () => {
    const m = await derive(
      `import { createSignal } from "solid-js";
export function Card(props: { label: string }) {\n` +
        `  const [n, setN] = createSignal(0);\n` +
        `  return <Text value={n} />;\n` +
        `}\n`,
    );
    expect(m.componentNodes.has("Card")).toBe(true);
  });
});
