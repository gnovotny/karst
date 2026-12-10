import {
  asModuleProjectId,
  type ModuleProjectId,
} from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";

const encoder = new TextEncoder();

const fixtureProjectId = (seed: string): `prj_${string}` =>
  hashCanonicalId("prj_", encoder.encode(seed));

/** Produce a shape-valid, deterministic module id for type-focused fixtures. */
export function testModuleProjectId(seed: string): ModuleProjectId {
  try {
    return asModuleProjectId(seed);
  } catch {
    // Human-readable fixture labels are deterministically lifted into valid ids.
  }
  return asModuleProjectId(fixtureProjectId(`module:${seed}`));
}
