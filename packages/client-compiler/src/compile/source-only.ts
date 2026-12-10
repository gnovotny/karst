import { hashCanonicalId } from "@karst/crypto";
import { isClientModuleUrlOf } from "@karst/atlas";

import { ClientCompileError } from "./contracts";
import type { EmitRevisionInput, EmitRevisionOutput, EmittedModule } from "./contracts";
import { emitRevision, type EcosystemBundleBuilder } from "./emit-revision-core";
import { ecosystemSpecifiers, SOLID_CORE } from "./ecosystem-specifiers";

export const SOURCE_ONLY_LIBRARY_SPECIFIERS = Object.freeze([...SOLID_CORE].sort());

export function sourceOnlyRequestedEcosystemSpecifiers(
  foreignSpecifiers: readonly string[],
): readonly string[] {
  return Object.freeze(ecosystemSpecifiers(foreignSpecifiers));
}

const refuseSourceOnlyEcosystemBundling: EcosystemBundleBuilder = async () => {
  throw new ClientCompileError(
    "<ecosystem>",
    "transpile",
    "source-only client executor does not bundle ecosystem modules",
  );
};

export class SourceOnlyFrozenInputError extends ClientCompileError {
  readonly frozenInput = true as const;
}

export class SourceOnlyUnsupportedSpecifierError extends Error {
  readonly unsupportedSpecifiers: readonly string[];

  constructor(specifiers: readonly string[]) {
    super(`source-only client executor does not support ${JSON.stringify(specifiers)}`);
    this.name = "SourceOnlyUnsupportedSpecifierError";
    this.unsupportedSpecifiers = Object.freeze([...specifiers]);
  }
}

export interface SourceOnlyEmitInput {
  readonly installedGraphIdentity: `b3:${string}`;
  readonly revision: EmitRevisionInput;
  readonly library: EmittedModule;
  readonly ecosystem?: SourceOnlyEcosystemInput;
}

export interface SourceOnlyEcosystemInput {
  readonly module: EmittedModule;
  /** Exact sorted bare-specifier roster actually compiled into `module`. */
  readonly coveredSpecifiers: readonly string[];
}

export interface SourceOnlyEmitOutput extends EmitRevisionOutput {
  readonly installedGraphIdentity: `b3:${string}`;
}

async function verifyEmittedModule(module: EmittedModule, slot: string): Promise<EmittedModule> {
  let hash: string;
  try {
    hash = hashCanonicalId("b3:", module.bytes);
  } catch (error) {
    throw new SourceOnlyFrozenInputError(
      slot,
      "transpile",
      "prebuilt module content could not be hashed",
      error,
    );
  }
  if (hash !== module.hash) {
    throw new SourceOnlyFrozenInputError(
      slot,
      "transpile",
      `prebuilt module hash ${JSON.stringify(module.hash)} does not match content ${JSON.stringify(hash)}`,
    );
  }
  const url = module.url;
  if (!isClientModuleUrlOf(url, hash)) {
    throw new SourceOnlyFrozenInputError(
      slot,
      "transpile",
      `prebuilt module URL ${JSON.stringify(url)} does not match content ${JSON.stringify(hash)}`,
    );
  }
  return Object.freeze({
    bytes: module.bytes,
    hash,
    url,
    map: module.map,
  });
}

/**
 * Emit one client revision from prebuilt, content-verified library and optional
 * ecosystem modules. This path never locates a Karst checkout and never calls
 * `buildClientLibrary` or an ecosystem bundler.
 */
export async function emitSourceOnlyRevision(
  input: SourceOnlyEmitInput,
): Promise<SourceOnlyEmitOutput> {
  if (!/^b3:[0-9a-f]{32}$/u.test(input.installedGraphIdentity)) {
    throw new SourceOnlyFrozenInputError(
      "<installed-authority>",
      "transpile",
      "source-only client executor requires an exact installed graph identity",
    );
  }
  const library = await verifyEmittedModule(input.library, "<library>");
  const ecoSpecs = sourceOnlyRequestedEcosystemSpecifiers(input.revision.foreignSpecifiers);
  const covered = input.ecosystem?.coveredSpecifiers ?? [];
  if (
    covered.some(
      (specifier, index) =>
        typeof specifier !== "string" ||
        specifier.length === 0 ||
        (index > 0 && covered[index - 1]! >= specifier),
    )
  ) {
    throw new SourceOnlyFrozenInputError(
      "<ecosystem>",
      "transpile",
      "prebuilt ecosystem covered-specifier roster is not canonical",
    );
  }
  if (ecoSpecs.length > 0 && input.ecosystem === undefined) {
    throw new SourceOnlyFrozenInputError(
      "<ecosystem>",
      "transpile",
      "source-only client executor requires a prebuilt ecosystem module for foreign specifiers",
    );
  }
  const uncovered = ecoSpecs.filter((specifier) => !covered.includes(specifier));
  if (uncovered.length > 0) {
    throw new SourceOnlyUnsupportedSpecifierError(uncovered);
  }
  const ecosystem =
    input.ecosystem === undefined
      ? undefined
      : await verifyEmittedModule(input.ecosystem.module, "<ecosystem>");
  const emitted = await emitRevision(
    input.revision,
    library,
    refuseSourceOnlyEcosystemBundling,
    ecosystem,
  );
  return Object.freeze({ ...emitted, installedGraphIdentity: input.installedGraphIdentity });
}
