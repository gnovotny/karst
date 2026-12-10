/** The `dependency_*` tools: advertised only beside a dependency transaction. */
import { describe, expect, it, vi } from "vitest";
import { createCoreAuthoringSurfaceDefinition } from "../src/agent-protocol-core.js";
import { preCapabilityProjection } from "../src/serving.js";
import type { ProtocolHost } from "../src/final-protocol-host.js";
import type { ToolInvocationContextV1 } from "../src/tool-invocation-context-v1.js";

const context: ToolInvocationContextV1 = {
  revision: 1,
  invocationId: `ati1_b3:${"a".repeat(32)}`,
  transport: "program-direct",
};
const dependencyTools = (options?: { readonly dependencyChanges?: boolean }) =>
  createCoreAuthoringSurfaceDefinition(preCapabilityProjection(), undefined, options)
    .toolSpecs.map((spec) => spec.name)
    .filter((name) => name.startsWith("dependency_"));

describe("dependency tools", () => {
  it("are advertised only where the service runs dependency transactions", () => {
    expect(dependencyTools()).toEqual(["dependency_add", "dependency_remove", "dependency_update"]);
    expect(dependencyTools({ dependencyChanges: false })).toEqual([]);
    const closed = createCoreAuthoringSurfaceDefinition(preCapabilityProjection(), undefined, {
      dependencyChanges: false,
    }).createSurface({} as ProtocolHost);
    expect(closed.has("dependency_add")).toBe(false);
  });

  it("answer a coded unavailable refusal while the session runs no transaction", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface(
      {} as ProtocolHost,
    );
    expect(await surface.call("dependency_add", { name: "octokit" }, context)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_DEPENDENCY_REQUEST_INVALID",
          repair: {
            id: "fix-dependency-request",
            params: { operation: "add", package: "octokit", reason: "unavailable" },
          },
        },
      ],
    });
  });

  it("hand the operation to the host's transaction", async () => {
    const dependencyChange = vi.fn(async () => ({
      revision: 2,
      outcome: "unchanged",
      changeId: `dep1_b3:${"b".repeat(32)}`,
      origin: "update",
      dependencyIdentity: "b3:x",
      acceptedRevisionId: null,
      changed: [],
      newPackages: [],
      warnings: [],
      diagnostics: [],
    }));
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface({
      dependencyChange,
    } as unknown as ProtocolHost);
    expect(await surface.call("dependency_update", { name: "ms" }, context)).toMatchObject({
      outcome: "unchanged",
    });
    expect(dependencyChange).toHaveBeenCalledWith({ kind: "update", name: "ms" });
  });

  it("take an https: tarball range and refuse the sources the lockfile model refuses", async () => {
    const dependencyChange = vi.fn(async () => ({
      revision: 2,
      outcome: "unchanged",
      changeId: `dep1_b3:${"b".repeat(32)}`,
      origin: "add",
      dependencyIdentity: "b3:x",
      acceptedRevisionId: null,
      changed: [],
      newPackages: [],
      warnings: [],
      diagnostics: [],
    }));
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface({
      dependencyChange,
    } as unknown as ProtocolHost);
    const url = "https://pkg.pr.new/solid-three@dcd9e3d";
    await surface.call("dependency_add", { name: "solid-three", range: url }, context);
    await surface.call("dependency_update", { name: "solid-three", range: url }, context);
    expect(dependencyChange.mock.calls).toEqual([
      [{ kind: "add", name: "solid-three", range: url }],
      [{ kind: "update", name: "solid-three", range: url }],
    ]);
    for (const range of [
      "http://pkg.pr.new/solid-three@dcd9e3d",
      "git+https://github.com/solidjs-community/solid-three.git",
      "https://github.com/solidjs-community/solid-three.git",
      "file:../solid-three.tgz",
      "https://pkg.pr.new/solid three",
    ]) {
      expect(
        await surface.call("dependency_add", { name: "solid-three", range }, context),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_PROJECT_CHANGE_INVALID" }],
      });
    }
    expect(dependencyChange).toHaveBeenCalledTimes(2);
  });
});
