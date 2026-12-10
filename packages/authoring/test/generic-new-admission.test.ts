import { readFileSync } from "node:fs";

import { type NormNode } from "@karst/nf-core";
import { New } from "@karst/nf-core/nodes";
import { printProject } from "@karst/nf-transform";
import {
  AUTHORED_NF_CHILD_ROLES_BY_KIND,
  decodeAuthoredSiteRoster,
  encodeAuthoredSiteRoster,
} from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import { expect, test } from "vitest";

import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";

function descendants(node: NormNode): NormNode[] {
  return [node, ...node.children.flatMap(descendants)];
}

test("the exact refused inventory Map constructors preserve project and occurrence identity", async () => {
  // Batch16 run4 first patch, retained without source repair. This exercises
  // derivation and canonical correspondence, not the independent TS gate.
  const sources = ["schema.tsx", "operations.tsx"].map((name) => ({
    path: `src/${name}`,
    source: readFileSync(new URL(`./fixtures/generic-new/${name}.txt`, import.meta.url), "utf8"),
  }));
  const project = await deriveProject(sources);
  const constructors = project.files
    .flatMap((file) => descendants(file.module.nf))
    .filter((node) => New.is(node) && New.callee(node).atoms[0] === "Map");
  expect(constructors).toHaveLength(2);
  for (const constructor of constructors) {
    if (!New.is(constructor)) throw new Error("expected New");
    expect(New.args(constructor)).toEqual([]);
    expect(New.typeArgs(constructor).map((node) => node.children[0]!.atoms[0])).toEqual([
      "string",
      "number",
    ]);
  }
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
  const head = {
    sessionId: "generic-new",
    walEpoch: "generic-new",
    seq: 0,
    projectId: hashCanonicalId("npr2_b3:", new TextEncoder().encode(project.id)),
  };
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, head);
  expect(roster.rows.length).toBeGreaterThan(0);
  expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(roster))).toEqual(roster);
  // Canonical printing adds explicit source braces around unbraced statements;
  // those authored block occurrences legitimately differ from the original.
  const reprintedRoster = deriveAuthenticatedAuthoredSiteRoster(reparsed, head);
  expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(reprintedRoster))).toEqual(
    reprintedRoster,
  );
  expect(AUTHORED_NF_CHILD_ROLES_BY_KIND.New).toEqual(["callee", "type-arguments", "argument"]);
});
