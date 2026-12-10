// The auth guidance's examples, through the derivation and the assessment a save runs. The fence
// census (`guidance-fences-conformance.test.ts`) stops at normalization, which neither walks a rule's
// paths over the roster nor reads `auth.roles`.
import { describe, expect, it, vi } from "vitest";
import { projectionFor } from "@karst/authoring-surface/final-authoring-surface";
import { splitFileEnvelope } from "@karst/nf-transform";
import { extractStrictGuidanceFences } from "../../authoring-surface/src/guidance-fences";
import { deriveProject } from "../../authoring/src/project-derive";
import { refuseUndeclaredAccessRolesV1 } from "../src/project-access-role-admission.js";

vi.mock("@karst/authoring/project-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/authoring/project-session")>()),
  abandonProjectAuthoringAttemptV1: async () => ({ kind: "released" }),
  bindProjectAuthoringAttemptLifecycleV1: () => undefined,
}));

const ARTIFACT = {
  routing: undefined,
  artifactPins: { programId: "program:auth-guidance", activationId: "activation:auth-guidance" },
};

const sections = projectionFor({ authEnabled: true, storageEnabled: true, authSignup: "invite" })
  .topics.get("auth")!
  .sections.filter((section) => ["access rules", "people"].includes(section.heading));

/** The section's project examples: TSX fences that name their files. */
function examples(heading: string): string[] {
  const section = sections.find((candidate) => candidate.heading === heading)!;
  return extractStrictGuidanceFences(section.text)
    .filter((fence) => fence.info === "tsx" && fence.source.includes("// file: "))
    .map((fence) => fence.source);
}

async function assess(files: ReturnType<typeof splitFileEnvelope>, declaredRoles: string[]) {
  const derived = await deriveProject(files, ARTIFACT);
  const answer = { kind: "ready", candidate: {}, work: {} };
  return refuseUndeclaredAccessRolesV1({
    host: {
      authoring: { assess: async () => answer, commit: async () => undefined },
      preparedPreviewMaterial: () => ({ facts: { derived } }),
      acceptedSnapshot: () => null,
    } as never,
    declaredRoles,
  }).assess({} as never, undefined as never);
}

describe("auth guidance examples", () => {
  it("serves both sections, each with one project example", () => {
    expect(sections.map((section) => section.heading)).toEqual(["access rules", "people"]);
    expect(examples("access rules")).toHaveLength(1);
    expect(examples("people")).toHaveLength(1);
  });

  it.each(["access rules", "people"])(
    "the %s example derives and passes assessment with no app roles listed",
    async (heading) => {
      const files = splitFileEnvelope(examples(heading)[0]!);
      expect(await assess(files, [])).toMatchObject({ kind: "ready" });
    },
  );
});
