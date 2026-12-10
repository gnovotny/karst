import * as schema from "@karst/nf-core";
import { expect, test } from "vitest";

import { assignIds } from "../src/hash";
import { proto, type ProtoNode } from "../src/proto";
import { normalizeProjectModules, projectIdOf } from "../src/project";
import { admitWireProject } from "../src/wire-admission";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const path = "app/main.tsx";

async function decodedFiles(source: string) {
  const project = await normalizeProjectModules([{ path, source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  return {
    projectId: await projectIdOf(project),
    files: project.files.map((file) => ({
      path: file.path,
      imports: file.imports,
      nf: schema.decode(schema.encode(file.nf)),
    })),
  };
}

test.each([
  [
    "callback containers",
    `export function App(props: { label: string }) {
    return <button {...{ onClick: () => props.label, nested: [() => props.label] }} />;
  }`,
  ],
  [
    "helper operands",
    `function makeBag(label: string) { return { title: label }; }
  export function App(props: { label: string }) {
    return <button {...makeBag(props.label)} />;
  }`,
  ],
  [
    "nested JSX callbacks",
    `export function App(props: { label: string }) {
    return <div {...{ children: () => <span>{props.label}</span> }} />;
  }`,
  ],
])("source and decoded wire preserve spread %s", async (_name, source) => {
  const { files, projectId } = await decodedFiles(source);
  expect((await admitWireProject(files, "wire")).projectId).toBe(projectId);
});

test.each([
  ["operand read", "{ title: existingCapture() }"],
  ["nested callback", "{ nested: [() => existingCapture()] }"],
])("source and decoded wire refuse an unresolved spread %s", async (_name, operand) => {
  const source = `function existingCapture() { return "ok"; }
  export function App(props: {}) {
    return <button {...${operand}} />;
  }`;
  const invalid = source.replace(
    operand,
    operand.replaceAll("existingCapture", "missingSpreadCapture"),
  );
  await expect(
    normalizeProjectModules([{ path, source: invalid }], { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IDENTIFIER",
  });
  const { files } = await decodedFiles(source);
  const rewrite = (node: schema.NormNode): ProtoNode =>
    proto(
      node.kind,
      node.kind === "Ident" && node.atoms[0] === "existingCapture"
        ? ["missingSpreadCapture"]
        : node.atoms,
      node.children.map(rewrite),
      {
        ...(node.exported ? { exported: true } : {}),
        ...(node.defaultExport ? { defaultExport: true } : {}),
      },
    );
  const forged = await Promise.all(
    files.map(async (file) => ({
      ...file,
      nf: await assignIds(rewrite(file.nf)),
    })),
  );
  await expect(admitWireProject(forged, "wire")).rejects.toMatchObject({
    code: "KST_MALFORMED_WIRE_INPUT",
    message: expect.stringContaining("project fixpoint"),
    repair: { id: "refuse-wire" },
  });
});
