import {
  assemblyMarkerBodyV1,
  assemblyRecordSealV1,
  catalogRecordDigestV1,
  NO_CATALOG_RECORDS_V1,
  type CatalogRecordResolverV1,
} from "@karst/nf-core";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";
import { analyzeModule } from "../src/index";

const fields = {
  id: "a:effects",
  blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
  params: { collection: "issues" },
  parts: { main: { state: "present" as const, instance: "i:effects" } },
  borrowed: {},
};
const record = { ...fields, seal: assemblyRecordSealV1(fields) };
const digest = catalogRecordDigestV1(record);
const RECORD = `/** ${assemblyMarkerBodyV1(record.id, digest)} */\n`;
const catalogRecords: CatalogRecordResolverV1 = (d) => (d === digest ? record : undefined);
const foreignImports = [{ local: "first", specifier: "pkg", imported: "first" }];
const CODE = `import { first } from "pkg";
let count = 0;
export function bump() { count += 1; return first(count); }
export function App() { return <main onClick={() => bump()} />; }
`;

test("a module's assembly record is no top-level statement of effect analysis", async () => {
  const plain = await normalizeSource(CODE, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  const held = await normalizeSource(`${RECORD}${CODE}`, { catalogRecords });
  expect(held.children.at(-1)!.kind).toBe("Assembly");
  // The record evaluates nothing: every function has the effects it has without the record.
  const analysis = analyzeModule(held, { foreignImports, grants: [] });
  expect(analysis).toEqual(analyzeModule(plain, { foreignImports, grants: [] }));
  expect(Object.keys(analysis.functions).sort()).toEqual(["App", "bump"]);
  // A module of only its record analyzes as a module without code.
  const alone = await normalizeSource(RECORD, { catalogRecords });
  expect(alone.children.map((node) => node.kind)).toEqual(["Assembly"]);
  expect(analyzeModule(alone, { foreignImports: [], grants: [] }).functions).toEqual({});
});
