/**
 * Retained compiled-client occurrences under JSX render callbacks: derive
 * retains each nested map result at its authored occurrence, and the retained
 * set survives a canonical reprint and a non-semantic edit.
 */
import { describe, expect, test } from "vitest";
import { printModule, SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { type NormNode } from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import { derive } from "../src/module";

/** Content children of an Element; none for any other node. */
function contentOf(node: NormNode): readonly NormNode[] {
  return Element.is(node) ? Element.content(node) : [];
}

const NESTED_MAP_SOURCE =
  "export function L(props: { rows: string[][] }) { return <Context>{(api) => <Text>{props.rows.map((week) => <Text>{week.map((day) => <Text>{day.toString()}</Text>)}</Text>)}</Text>}</Context>; }\n";

describe("retained occurrences under render callbacks", () => {
  test("nested map retained occurrences survive reparse", async () => {
    const module = await derive(NESTED_MAP_SOURCE);
    const parents: NormNode[] = [];
    const visit = (node: NormNode): void => {
      if (
        contentOf(node).some(
          (child) =>
            child.kind === "Call" && child.children.some((argument) => argument.kind === "Arrow"),
        )
      ) {
        parents.push(node);
      }
      node.children.forEach(visit);
    };
    visit(module.nf);
    expect(parents).toHaveLength(2);
    for (const parent of parents) {
      const call = contentOf(parent).find((child) => child.kind === "Call")!;
      expect(module.retainedCompiledExpressions?.has(call)).toBe(true);
    }
    const reparsed = await derive(
      printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    );
    const reformatted = await derive(`// nonsemantic edit\n${NESTED_MAP_SOURCE}`);
    for (const candidate of [reparsed, reformatted]) {
      expect(candidate.nf.id).toBe(module.nf.id);
      expect([...candidate.liftedNodes.keys()]).toEqual([]);
      expect(candidate.retainedCompiledExpressions?.size).toBe(
        module.retainedCompiledExpressions?.size,
      );
    }
  });
});
