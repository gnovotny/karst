import { parseSync, types as t } from "@babel/core";
import { expect, test } from "vitest";
import { deriveProject } from "../../authoring/src/project-derive";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences";
import { transformDeclaration } from "../src/compile/identity-transform";
import { observeCompiledDeclaration } from "../src/compile/site-observation";
import { forRetentionDescriptor } from "../src/compile/for-retention";
import { effectiveJsxAttribute } from "../src/compile/jsx-attributes";

function opening(attributes: string): t.JSXOpeningElement {
  const ast = parseSync(`const view = <For ${attributes} />`, {
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
  })!;
  const declaration = ast.program.body[0];
  if (!t.isVariableDeclaration(declaration) || !t.isJSXElement(declaration.declarations[0]!.init)) {
    throw new Error("fixture must be JSX");
  }
  return declaration.declarations[0]!.init.openingElement;
}

test("closed spreads preserve effective selector proof and opaque overrides erase it", () => {
  expect(forRetentionDescriptor(opening("keyed={row => row.id} {...{ each: rows }}"))).toEqual({
    selectorPath: ["id"],
  });
  expect(forRetentionDescriptor(opening("{...{ keyed: row => row.id }}"))).toEqual({
    selectorPath: ["id"],
  });
  expect(effectiveJsxAttribute(opening("each={oldRows} {...props}"), "each").kind).toBe("unknown");
  expect(effectiveJsxAttribute(opening("{...props} each={newRows}"), "each")).toMatchObject({
    kind: "known",
    value: { type: "Identifier", name: "newRows" },
  });
});

async function compiled(attributes: string) {
  const path = "app/main.tsx";
  const slot = `${path}#View`;
  const source = `import { For } from "solid-js";
    function View(props: { each: string[]; keyed: boolean }) {
      return <For ${attributes}>{(row) => <span>{row}</span>}</For>;
    }`;
  const derived = await deriveProject([{ path, source }]);
  const rows = deriveAuthenticatedAuthoredSiteRows(derived).filter((row) => row.kind === "element");
  const positions = rows.map((row) => {
    const prefix = source.slice(0, row.span.start).split("\n");
    return { row, line: prefix.length, column: prefix.at(-1)!.length + 1 };
  });
  const output = transformDeclaration({
    def: slot,
    source,
    slotIds: new Set([slot]),
    authoredSites: rows.map((row) => ({ ref: row.ref, contentId: row.contentId, head: row.head })),
    nfIdOf(line, column) {
      const found = positions.find(
        (position) => position.line === line && position.column === column,
      );
      return found === undefined
        ? undefined
        : { id: found.row.contentId, startLine: line, startColumn: column };
    },
  });
  return { output, observation: observeCompiledDeclaration(source, output, slot) };
}

test.each([
  "{...{ each: props.each, keyed: row => row }}",
  "each={[]} keyed={true} {...{ each: props.each, keyed: row => row }}",
  "{...props} each={props.each} keyed={row => row}",
])("compiled For observes the effective spread props: %s", async (attributes) => {
  const { observation } = await compiled(attributes);
  expect(observation.siteTree).toBeDefined();
  expect(observation.siteTree![0]!.eachSource).toBe("props.each");
  expect(observation.siteTree![0]!.keyedCapturesOuter).toBe(false);
});

test("opaque For props compile natively without claiming static continuity evidence", async () => {
  const { output, observation } = await compiled("each={[]} keyed={false} {...props}");
  expect(output.code).toContain('"for"');
  expect(output.code).toContain("...props");
  expect(observation.siteTree).toBeUndefined();
});

test("a spread-supplied capturing selector is observed as capturing", async () => {
  const { observation } = await compiled(
    '{...{ each: props.each, keyed: row => props.keyed ? row : "same" }}',
  );
  expect(observation.siteTree![0]!.keyedCapturesOuter).toBe(true);
});
