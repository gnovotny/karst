import { describe, expect, test } from "vitest";
import { elementAttributeFacts, type NormNode } from "@karst/nf-core";

import { checkPlatformControlTier0, deriveProject } from "../src/project-derive";

function firstElement(node: NormNode): NormNode | undefined {
  if (node.kind === "Element") return node;
  for (const child of node.children) {
    const found = firstElement(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

describe("spread operand derivation", () => {
  test.each([
    "function View(props: { title: string }) { return <div {...props} />; }",
    "function helper() {} function View() { return <button {...{ onClick: () => helper() }} />; }",
    "function helper() {} function makeProps() { return { onClick: () => helper() }; } function View() { return <button {...makeProps()} />; }",
  ])("retains the operand at its occurrence: %s", async (source) => {
    const project = await deriveProject([{ path: "app/main.tsx", source }]);
    const module = project.files[0]!.module;
    const element = firstElement(module.nf)!;
    const operand = element.children[0]!.children.find((child) => child.kind === "SpreadAttr")!
      .children[0]!;
    expect(module.retainedCompiledExpressions?.has(operand)).toBe(true);
  });

  test("unknown overrides erase earlier facts; later attributes restore them", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source:
          'function View(props: { title: string }) { return <div title="old" {...props} id="last" />; }',
      },
    ]);
    const module = project.files[0]!.module;
    const element = firstElement(module.nf)!;
    const facts = elementAttributeFacts(element);
    expect(facts.unknown).toBe(true);
    expect(facts.known.has("title")).toBe(false);
    expect(facts.known.get("id")?.value.atoms).toEqual(["last"]);
  });

  test("For spread children defer their callback shape to the installed checker", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: [
          'import { For, createMemo } from "solid-js";',
          "export function App() {",
          "  const rows = createMemo(() => [1]);",
          "  return <For {...{ each: rows(), children: (row: number) => <span>{row}</span> }} />;",
          "}",
        ].join("\n"),
      },
    ]);
    const element = firstElement(project.files[0]!.module.nf)!;
    expect(
      checkPlatformControlTier0("For", { project, filePath: "app/main.tsx", element }),
    ).toEqual({ ok: true });
  });
});
