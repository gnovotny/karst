import { readFileSync } from "node:fs";
import { printProject } from "@karst/nf-transform";
import {
  decode,
  deepEqualNode,
  encode,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { expect, test } from "vitest";
import { normalizeProjectSourcesForDerive } from "../src/project-derive";

test("the exact batch10 zero-parameter candidate preserves canonical source and wire identity", async () => {
  const source = readFileSync(
    new URL("../../nf-transform/test/fixtures/cc3/zero-parameters/app.tsx.txt", import.meta.url),
    "utf8",
  );
  const project = await normalizeProjectSourcesForDerive([{ path: "src/App.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const graph = project.files[0]!.nf;
  const templates: NormNode[] = [];
  const visit = (node: NormNode): void => {
    if (node.kind === "Element" && node.atoms[0] === "For") {
      templates.push(...node.children.filter((child) => child.kind === "Arrow"));
    }
    node.children.forEach(visit);
  };
  visit(graph);
  expect(templates.some((arrow) => arrow.children[0]!.children.length === 0)).toBe(true);
  expect(deepEqualNode(decode(encode(graph)), graph)).toBe(true);
  const printed = printProject(project);
  const reparsed = await normalizeProjectSourcesForDerive(
    printed.map(({ path, text }) => ({ path, source: text })),
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(deepEqualNode(reparsed.files[0]!.nf, graph)).toBe(true);
  expect(printProject(reparsed)).toEqual(printed);
});
