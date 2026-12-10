import { describe, expect, it } from "vitest";
import { canonicalDigest } from "../src/atomic-store.js";
import { ownManifestedPgliteRuntime } from "../src/pglite-runtime-manifest.js";

function manifest(viewMode?: string) {
  const body = {
    adapter: "local-process-v1",
    kind: "local-process-manifest-v3",
    projectRoot: "/tmp/project",
    lease: {},
    generation: 1,
    publicationRef: "publication",
    acceptedVersionId: "version",
    acceptedHead: {},
    acceptedRevisionId: "revision",
    acceptedRecordId: "record",
    ownedResourceIds: [],
    token: "a".repeat(32),
    endpoint: {},
    candidateDirectory: "/tmp/candidate",
    payloadPath: "/tmp/candidate/payload",
    pidPath: `/tmp/.host-${"a".repeat(32)}/process.json`,
    launchOwnerPath: `/tmp/.host-${"a".repeat(32)}/launch-owner.json`,
    resources: {
      applicationProcess: {},
      httpSocket: {},
      temporaryDirectory: {},
      database: { kind: "absent" },
      schema: { kind: "absent" },
      container: {},
    },
    ...(viewMode === undefined ? {} : { viewMode }),
  };
  return { ...body, manifestDigest: canonicalDigest(body) };
}

describe("child runtime viewing manifest", () => {
  it("accepts an authenticated historical mode and keeps ordinary manifests valid", () => {
    expect(ownManifestedPgliteRuntime(manifest("historical"))).toMatchObject({
      viewMode: "historical",
    });
    expect(ownManifestedPgliteRuntime(manifest())).not.toHaveProperty("viewMode");
  });

  it("rejects unknown viewing policies and changing the mode after the manifest was sealed", () => {
    expect(() => ownManifestedPgliteRuntime(manifest("arbitrary"))).toThrow(
      "viewing mode is invalid",
    );
    expect(() => ownManifestedPgliteRuntime({ ...manifest(), viewMode: "historical" })).toThrow(
      "manifest digest does not re-derive",
    );
  });
});
