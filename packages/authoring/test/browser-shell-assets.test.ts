import { beforeAll, describe, expect, test } from "vitest";

import { admitPreviewArtifact, type AssetEntry } from "@karst/app-host";

import { deriveProject, type DerivedProject } from "../src/project-derive";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";

const ARTIFACT_SOURCE = "function ping(): number { return 1; }\n";

/** `hashCanonicalId("b3:", <empty bytes>)`. */
const EMPTY_CONTENT_ID = "b3:af1349b9f5f9a1a6a0404dea36dcc949";

const SHELL_ASSETS = [
  {
    path: "assets/shell.css",
    contentType: "text/css",
    bytesBase64: "",
    contentId: EMPTY_CONTENT_ID,
  },
  {
    path: "index.html",
    contentType: "text/html",
    bytesBase64: "",
    contentId: EMPTY_CONTENT_ID,
  },
  {
    path: "assets/shell.js",
    contentType: "text/javascript",
    bytesBase64: "",
    contentId: EMPTY_CONTENT_ID,
  },
] as const satisfies readonly AssetEntry[];

describe("publication browser-shell assets", () => {
  let project: DerivedProject;

  beforeAll(async () => {
    project = await deriveProject([{ path: "app/main.tsx", source: ARTIFACT_SOURCE }]);
  });

  function publish(assets?: readonly AssetEntry[]) {
    const carrier = project.files[0]!;
    return buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-a",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
        ...(assets === undefined ? {} : { assets }),
      },
    });
  }

  test("supplied shell assets ride the artifact sorted by path and unmodified", async () => {
    const artifact = await publish(SHELL_ASSETS);

    expect(artifact.assets).toEqual([SHELL_ASSETS[0], SHELL_ASSETS[2], SHELL_ASSETS[1]]);
  });

  test("no supplied shell preserves literal and serialized assets-key absence", async () => {
    const omitted = await publish();
    const empty = await publish([]);

    for (const artifact of [omitted, empty]) {
      expect(Object.prototype.hasOwnProperty.call(artifact, "assets")).toBe(false);
      expect(JSON.stringify(artifact)).not.toContain('"assets"');
    }
  });

  test("duplicate paths are not silently dropped, reordered, or deduplicated before coded host admission", async () => {
    const duplicates = [
      SHELL_ASSETS[0],
      { ...SHELL_ASSETS[0], bytesBase64: "YQ==" },
    ] as const satisfies readonly AssetEntry[];

    const artifact = await publish(duplicates);

    expect(artifact.assets).toEqual(duplicates);
    expect(admitPreviewArtifact(artifact)).toContainEqual({
      code: "KST_PREVIEW_ARTIFACT_INVALID",
      fault: "system",
      message: 'duplicate asset path "assets/shell.css"',
      repair: {
        id: "fix-preview-asset",
        params: { path: "assets/shell.css", reason: "duplicate" },
      },
    });
  });
});
