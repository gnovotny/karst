/**
 * Linking's runtime walks and program JSX classification never read below a type edge: over
 * the type corpus, a copy whose type subtrees throw on
 * any read resolves the same references and classifies the same. Unit preparation also validates
 * and encodes the whole module (structural walks), so the poisoned copy is compared at the
 * reference walk that resolves bindings, and the plain module must link. Qualification has no such
 * entry point: it accepts only an admitted record.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";

import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  declarationLocalNames,
  moduleStatements,
  type NfProjectEnvelope,
  type NormNode,
  type PartitionManifest,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";

import { poisonTypeEdges } from "../../../nf-transform/test/poison-type-edges";
import { freeModuleReferences } from "../../src/record/link-support";
import { coldAdmit } from "./cold-link";
import { jsxConfidenceRefusals } from "../../src/record/jsx-confidence";

const CORPUS = new URL("../../../nf-transform/test/fixtures/type-corpus/", import.meta.url);
/** `references.ts` imports a generic `Row` type. */
const ROWS = { path: "app/rows.ts", source: "export type Row<T = string> = { id: T };\n" };

/** A JSX module whose components, reads and elements carry annotations and type arguments. */
const JSX_MODULE = `import { createSignal } from "solid-js";
function Pick<Row>(props: { rows: readonly Row[]; label: string }) { return <i>{props.label}{props.rows.length}</i>; }
let shade: "light" | "dark" = "light";
const LIMIT: number = 2;
export function App(props: { title: string }) {
  const [count, setCount] = createSignal<number>(0);
  const style: { color: string } = { color: "red" };
  let label: string = "a";
  return <div style={style} title={props.title as string}>
    <Pick<number> rows={[1, LIMIT]} label={shade} />
    <b class={label}>{label}</b>
    <button onClick={(event: MouseEvent): void => { shade = "dark"; setCount(count() + 1); }}>{count()}</button>
  </div>;
}
`;

interface Case {
  readonly name: string;
  readonly path: string;
  readonly source: string;
}

function corpusCases(): Case[] {
  const cases = readdirSync(CORPUS)
    .filter((name) => /\.tsx?$/u.test(name))
    .sort()
    .map((name) => ({
      name,
      path: name.endsWith(".tsx") ? "app/main.tsx" : "app/main.ts",
      source: readFileSync(new URL(name, CORPUS), "utf8"),
    }));
  return [...cases, { name: "jsx module", path: "app/main.tsx", source: JSX_MODULE }];
}

describe("runtime walkers in nf stop at the type edge", () => {
  test("linking and JSX classification of the type corpus never read a type subtree", async () => {
    let poisoned = 0;
    let linked = 0;
    for (const { name, path, source } of corpusCases()) {
      const project = await normalizeProjectModules([{ path, source }, ROWS], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const file = project.files.find((entry) => entry.path === path)!;
      const guarded = poisonTypeEdges(file.nf);
      poisoned += guarded.count;

      const envelope = (module: NormNode): NfProjectEnvelope => ({
        files: project.files.map((entry) => ({
          path: entry.path,
          module: entry.path === path ? module : entry.nf,
          imports: entry.imports,
        })),
        exports: projectExportRowsV1(project.files),
      });
      // The partition owns every named top-level declaration of the module.
      const manifest: PartitionManifest = {
        partitionId: "nf",
        projection: "server",
        ownedModules: [{ modulePath: path, moduleId: file.nf.id }],
        owned: moduleStatements(file.nf).flatMap((statement) =>
          declarationLocalNames(statement).map((localName) => ({
            modulePath: path,
            localName,
            nodeId: statement.id,
            cellKind: statement.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
          })),
        ),
        entries: [],
        externalPartitions: [],
        partitionDependencyEdges: [],
        environment: [],
      };
      if (coldAdmit(envelope(file.nf), manifest).ok) linked += 1;
      // The references each statement's bindings are resolved from, with and without JSX tags.
      const facts = (module: NormNode) =>
        moduleStatements(module).map((statement) => [
          freeModuleReferences(statement, false),
          freeModuleReferences(statement, true),
        ]);
      expect(facts(guarded.node), name).toEqual(facts(file.nf));

      const refusals = (module: NormNode) =>
        jsxConfidenceRefusals(module, file.imports, () => true).map((refusal) => ({
          kind: refusal.kind,
          binding: refusal.binding,
          replacement: refusal.replacement,
          node: refusal.node.id,
        }));
      expect(refusals(guarded.node), name).toEqual(refusals(file.nf));
      // A never-reassigned annotated `let` the compiler bakes: the classification has work to do.
      if (name === "jsx module") {
        expect(refusals(file.nf)).toContainEqual(
          expect.objectContaining({ kind: "jsx-let-confidence", binding: "label" }),
        );
      }
    }
    expect(poisoned).toBeGreaterThan(50);
    expect(linked).toBeGreaterThan(5);
  });
});
