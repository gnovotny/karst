import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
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
} from "./project-dependencies-fixture.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const sha256 = (source: string): `sha256:${string}` =>
  `sha256:${createHash("sha256").update(source).digest("hex")}`;

test("The checker checks the rejected booking source through the installed karst/db declarations", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-ecosystem-profile-"));
  try {
    await installTestReleasePackages(root);
    const installed = await installTestDependencies(root);
    const dialect = installedCheckerProjectDialectV1(
      emitProjectDialectDts(createProjectCatalogServing().servingProjection),
    );
    const installedChecker = installedTypeCheckerAuthority(installed, false, dialect, "tsrs");

    // Exact rejected booking source must reach real checker diagnostics, rather
    // than a system refusal before checking its ordinary authored types.
    const documents = await Promise.all(
      ["schema", "operations"].map(async (name) => {
        const source = await readFile(
          new URL(`./fixtures/ecosystem-profile/${name}.tsx.txt`, import.meta.url),
          "utf8",
        );
        return {
          path: `src/${name}.tsx`,
          source,
          sourceSha256: sha256(source),
          componentTargets: [],
        };
      }),
    );
    const collectionSource = generateProjectCollectionTypings(
      {
        files: [
          {
            path: documents[0]!.path,
            nf: await normalizeSource(documents[0]!.source, {
              catalogRecords: NO_CATALOG_RECORDS_V1,
            }),
            imports: [],
          },
        ],
      },
      createProjectCatalogServing().servingProjection,
    ).declarations;
    const created = await createInstalledCheckerVerdictBackendV1(installedChecker.authority);
    expect(created.kind).toBe("ready");
    if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
    try {
      const checked = await created.backend.open({
        sourceManifestId: `sm1_b3:${"1".repeat(32)}`,
        documents: [...documents].sort((left, right) => left.path.localeCompare(right.path)),
        collectionDeclaration: { source: collectionSource, sourceSha256: sha256(collectionSource) },
      });
      expect(checked.kind, JSON.stringify(checked)).toBe("checked");
      if (checked.kind !== "checked") throw new Error(JSON.stringify(checked.diagnostics));
      expect(checked.verdict.diagnostics.length).toBeGreaterThan(0);
      expect(
        checked.verdict.diagnostics.every(
          (row) => row.code === "KST_TYPE_ERROR" && row.fault === "user",
        ),
      ).toBe(true);
      expect(await created.backend.settle(checked.candidate, "abandoned")).toMatchObject({
        kind: "settled",
      });
    } finally {
      await created.backend.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
