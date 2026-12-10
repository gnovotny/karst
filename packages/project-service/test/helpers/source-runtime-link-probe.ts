/**
 * A `sourceRuntime.linkModule` for `bootstrap-binding.test.ts`: records each call's authority root
 * in `globalThis.sourceRuntimeLinks`, checks that the start holds the project's mutation lease while
 * it links (another holder is refused), then refuses as a project whose packages are not installed.
 */
import { sourceProjectPackagesRefused } from "../../src/diagnostics.js";
import { acquireProjectMutationLease } from "../../src/mutation-lease.js";
import { nodeProjectRootFileSystem } from "../../src/node-adapters.js";
import { validateProjectRoot } from "../../src/project-root.js";

declare global {
  var sourceRuntimeLinks: string[] | undefined;
}

export async function linkSourceRuntimePackages(
  projectRoot: string,
  authorityRoot: string,
): Promise<never> {
  (globalThis.sourceRuntimeLinks ??= []).push(authorityRoot);
  const found = await validateProjectRoot(projectRoot, nodeProjectRootFileSystem);
  const held = await acquireProjectMutationLease(found).then(
    async (lease) => {
      await lease.close();
      return false;
    },
    (error: unknown) =>
      (error as { readonly code?: unknown }).code === "KST_MUTATION_LEASE_UNAVAILABLE",
  );
  if (!held) throw new Error("source mode linked packages without holding the mutation lease");
  throw sourceProjectPackagesRefused("not-installed", ["node_modules/three"], "install");
}
