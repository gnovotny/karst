import { performance } from "node:perf_hooks";

import { HASH_BINDING, acquireBlake3_256, type Blake3Hasher } from "@karst/crypto";
import type { NormNode } from "@karst/nf-core";

import { deriveProject } from "../src/project-derive";
import type { ProfileBinding, ProfileIdentity } from "./derive-project-hashing-core";

export interface ProfileDeriveInput {
  readonly sources: readonly {
    readonly path: string;
    readonly source: string;
  }[];
  readonly options?: {
    readonly artifactPins?: {
      readonly programId: string;
      readonly activationId: string;
    };
  };
}

export interface ProfileDeriveResult {
  readonly binding: ProfileBinding;
  readonly elapsedMs: number;
  readonly identity: ProfileIdentity;
}

export const resolvedBinding = HASH_BINDING as ProfileBinding;

function countNodes(node: NormNode): number {
  let count = 1;
  for (const child of node.children) {
    count += countNodes(child);
  }
  return count;
}

function identityOf(project: Awaited<ReturnType<typeof deriveProject>>): ProfileIdentity {
  return Object.freeze({
    projectId: project.id,
    modules: Object.freeze(
      project.files
        .map(({ path, module }) => Object.freeze([path, module.nf.id] as const))
        .sort(([left], [right]) => left.localeCompare(right)),
    ),
    autofixCount: project.autofixCount,
    nfNodes: project.files.reduce((total, { module }) => total + countNodes(module.nf), 0),
  });
}

export async function deriveOnce(input: ProfileDeriveInput): Promise<ProfileDeriveResult> {
  const startedAt = performance.now();
  const project = await deriveProject(input.sources, { routing: undefined, ...input.options });
  const elapsedMs = performance.now() - startedAt;
  return Object.freeze({
    binding: resolvedBinding,
    elapsedMs,
    identity: identityOf(project),
  });
}

let profileHasher: Promise<Blake3Hasher> | undefined;

export async function hashPayloadCorpus(payloads: readonly Uint8Array[]): Promise<number> {
  profileHasher ??= acquireBlake3_256();
  const hasher = await profileHasher;
  const startedAt = performance.now();
  for (const payload of payloads) {
    hasher.init();
    hasher.update(payload);
    hasher.digest("binary");
  }
  return performance.now() - startedAt;
}
