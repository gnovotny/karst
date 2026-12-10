import { readFileSync } from "node:fs";
import { decode, encode } from "@karst/nf-core";
import { printProject } from "@karst/nf-transform";
import { expect, test } from "vitest";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";

test("the exact rejected booking helper preserves its optional slot through project and wire projection", async () => {
  // Exact batch25 run2 call2 files; derivation does not claim the separate TS gate passed.
  const sources = ["schema", "operations"].map((name) => ({
    path: `src/${name}.tsx`,
    source: readFileSync(
      new URL(`./fixtures/optional-helper/${name}.tsx.txt`, import.meta.url),
      "utf8",
    ),
  }));
  const project = await deriveProject(sources);
  const module = project.files.find((file) => file.path === "src/operations.tsx")!.module.nf;
  const helper = module.children.find(
    (node) => node.kind === "FuncDecl" && node.atoms[0] === "validate",
  )!;
  expect(helper.children[0]!.children.at(-1)!.atoms).toEqual(["skipId", "optional"]);
  expect(decode(encode(module))).toEqual(module);
  const printed = printProject({
    files: project.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: project.autofixCount,
    rewrites: project.rewrites,
    classDegrades: [],
  });
  const reparsed = await deriveProject(
    printed.map((file) => ({ path: file.path, source: file.text })),
  );
  expect(reparsed.files.map((file) => file.module.nf.id)).toEqual(
    project.files.map((file) => file.module.nf.id),
  );
});
