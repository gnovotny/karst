import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { emitProjectDialectDts, normalizeSource } from "@karst/nf-transform";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
} from "@karst/ts-checker";
import { generateProjectCollectionTypings } from "../../authoring/src/project-collection-typings.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testProjectDependencies,
} from "./project-dependencies-fixture.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const sha256 = (source: string): `sha256:${string}` =>
  `sha256:${createHash("sha256").update(source).digest("hex")}`;

interface CheckedDocument {
  readonly path: string;
  readonly source: string;
  readonly sourceSha256: `sha256:${string}`;
  readonly componentTargets: readonly [];
}

function checkedDocument(path: string, source: string): CheckedDocument {
  return { path, source, sourceSha256: sha256(source), componentTargets: [] };
}

const projection = createProjectCatalogServing().servingProjection;
let root: string;
let installedChecker: ReturnType<typeof installedTypeCheckerAuthority>;

// One installed release serves both cases; each case starts its own backend.
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-checker-union-create-"));
  await installTestReleasePackages(root);
  await installTestDependencies(root);
  installedChecker = installedTypeCheckerAuthority(
    await testProjectDependencies(root),
    false,
    installedCheckerProjectDialectV1(emitProjectDialectDts(projection)),
    "tsrs",
  );
}, 60_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Checks `documents` with the release's tsrs over the collection typings of `schema`. */
async function installedCheckerDiagnostics(
  documents: readonly CheckedDocument[],
  schema: CheckedDocument,
) {
  const collectionSource = generateProjectCollectionTypings(
    {
      files: [
        {
          path: schema.path,
          nf: await normalizeSource(schema.source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
          imports: [],
        },
      ],
    },
    projection,
  ).declarations;
  const created = await createInstalledCheckerVerdictBackendV1(installedChecker.authority);
  expect(created.kind).toBe("ready");
  if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
  try {
    const checked = await created.backend.open({
      sourceManifestId: `sm1_b3:${"2".repeat(32)}`,
      documents: [...documents].sort((left, right) => left.path.localeCompare(right.path)),
      collectionDeclaration: { source: collectionSource, sourceSha256: sha256(collectionSource) },
    });
    expect(checked.kind, JSON.stringify(checked)).toBe("checked");
    if (checked.kind !== "checked") throw new Error(JSON.stringify(checked.diagnostics));
    expect(await created.backend.settle(checked.candidate, "abandoned")).toMatchObject({
      kind: "settled",
    });
    return checked.verdict.diagnostics;
  } finally {
    await created.backend.close();
  }
}

test("installed checker preserves dynamic collection create fields in the exact rejected booking source", async () => {
  // Exact batch26 run5 call3 schema and operations. Unrelated authored enum
  // and nullable errors remain errors; this does not claim whole-app acceptance.
  const documents = await Promise.all(
    ["schema", "operations"].map(async (name) =>
      checkedDocument(
        `src/${name}.tsx`,
        await readFile(
          new URL(`./fixtures/collection-union-create/${name}.tsx.txt`, import.meta.url),
          "utf8",
        ),
      ),
    ),
  );
  const diagnostics = await installedCheckerDiagnostics(documents, documents[0]!);
  expect(diagnostics, JSON.stringify(diagnostics)).toHaveLength(2);
  expect(diagnostics.every((row) => row.code === "KST_TYPE_ERROR" && row.fault === "user")).toBe(
    true,
  );
  expect(diagnostics.some((row) => row.message.includes("capacity"))).toBe(false);
  expect(
    diagnostics.some((row) => row.message.includes("confirmed") && row.message.includes("string")),
  ).toBe(true);
  expect(diagnostics.some((row) => row.message.includes("string | null"))).toBe(true);
}, 60_000);

test("installed checker admits the taught relationship and join pair", async () => {
  // The data guidance's relationship example, file by file, as the agent reads it.
  const guidance = await readFile(
    new URL("../../authoring-surface/guidance/data.md", import.meta.url),
    "utf8",
  );
  const section = guidance.slice(guidance.indexOf("## explicit relationships and aggregates"));
  const start = section.indexOf("```tsx\n") + "```tsx\n".length;
  const fence = section.slice(start, section.indexOf("\n```", start));
  const documents = fence
    .split(/^\/\/ file: /mu)
    .filter((part) => part.length > 0)
    .map((part) => {
      const newline = part.indexOf("\n");
      return checkedDocument(part.slice(0, newline), part.slice(newline + 1));
    });
  expect(documents.map((document) => document.path)).toEqual([
    "src/server/users.ts",
    "src/team-operations.tsx",
    "src/team-data.tsx",
  ]);
  const diagnostics = await installedCheckerDiagnostics(documents, documents[0]!);
  expect(diagnostics, JSON.stringify(diagnostics)).toEqual([]);
}, 60_000);
