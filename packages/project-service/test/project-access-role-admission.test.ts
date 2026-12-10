// A candidate naming a role outside `auth.roles`, at the assessment every save passes.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deriveProject } from "../../authoring/src/project-derive";
import type { EntityStatement } from "@karst/nf-core";
import {
  refuseUndeclaredAccessRolesV1,
  type ProjectAcceptedEntitiesReadV1,
} from "../src/project-access-role-admission.js";
import { acceptedRulesUnheldRoles } from "../src/project-auth-start.js";

const abandon = vi.hoisted(() => vi.fn(async () => ({ kind: "released" })));
vi.mock("@karst/authoring/project-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/authoring/project-session")>()),
  abandonProjectAuthoringAttemptV1: abandon,
  bindProjectAuthoringAttemptLifecycleV1: () => undefined,
}));

const declared = (rule: string) => [
  {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
export const Invoice = collection("invoice", { amount: { type: "number" } }, { access: { read: ${rule} } });
`,
  },
];
const ARTIFACT = {
  routing: undefined,
  artifactPins: { programId: "program:roles", activationId: "activation:roles" },
};

async function assessed(
  rule: string,
  declaredRoles: readonly string[],
  kind = "ready",
  acceptedEntities?: ProjectAcceptedEntitiesReadV1,
) {
  const derived = await deriveProject(declared(rule), ARTIFACT);
  const candidate = {};
  const answer = { kind, candidate, work: {} };
  const delegate = { assess: vi.fn(async () => answer), commit: vi.fn() };
  const authoring = refuseUndeclaredAccessRolesV1({
    host: {
      authoring: delegate,
      preparedPreviewMaterial: () => ({ facts: { derived } }),
      acceptedSnapshot: () => ({ revision: 3 }),
    } as never,
    declaredRoles,
    ...(acceptedEntities === undefined ? {} : { acceptedEntities }),
  });
  return { result: await authoring.assess({} as never, undefined as never), answer, candidate };
}

describe("a rule's roles at assessment", () => {
  beforeEach(() => abandon.mockClear());

  it("refuses a role auth.roles does not list, releasing the candidate", async () => {
    for (const kind of ["ready", "confirmation-required"]) {
      abandon.mockClear();
      const { result, candidate } = await assessed('{ role: "ghost" }', ["staff"], kind);
      expect(result).toMatchObject({
        kind: "refused",
        stage: "preparation",
        diagnostics: [
          {
            code: "KST_COLLECTION_ACCESS_INVALID",
            fault: "user",
            repair: {
              id: "fix-collection-access",
              params: { reason: "unknown-role", collection: "invoice", path: "read.role" },
            },
          },
        ],
      });
      expect(abandon.mock.calls).toEqual([[expect.anything(), candidate]]);
    }
  });

  it("names the rule's location and not the role", async () => {
    const { result } = await assessed('{ role: "ghost" }', []);
    expect(JSON.stringify(result)).not.toContain("ghost");
  });

  it("admits a listed role, and author and admin with nothing listed", async () => {
    for (const [rule, roles] of [
      ['{ role: "staff" }', ["staff"]],
      ['{ role: "author" }', []],
      ['{ role: "admin" }', []],
      ['"public"', []],
    ] as const) {
      const { result, answer } = await assessed(rule, roles);
      expect(result).toBe(answer);
    }
    expect(abandon).not.toHaveBeenCalled();
  });

  describe("a role removed from auth.roles, with an accepted rule naming it", () => {
    const entity = (name: string, access: unknown) =>
      ({ stmt: "entity", name, fields: {}, access }) as unknown as EntityStatement;
    const ACCEPTED = [entity("invoice", { read: { role: "finance" } })];
    const accepted: ProjectAcceptedEntitiesReadV1 = async () => ACCEPTED;

    it("admits a save that keeps the rule, and names the role at start", async () => {
      const { result, answer } = await assessed('{ role: "finance" }', [], "ready", accepted);
      expect(result).toBe(answer);
      expect(abandon).not.toHaveBeenCalled();
      expect(acceptedRulesUnheldRoles(ACCEPTED, [])).toEqual([
        "finance (invoice.access.read.role)",
      ]);
    });

    it("refuses a second rule naming it, and another unlisted role", async () => {
      for (const [rule, path] of [
        ['{ any: [{ role: "finance" }, { role: "finance" }] }', "read.any.1.role"],
        ['{ any: [{ role: "finance" }, { role: "ghost" }] }', "read.any.1.role"],
      ] as const) {
        const { result } = await assessed(rule, [], "ready", accepted);
        expect(result).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_COLLECTION_ACCESS_INVALID",
              repair: { params: { reason: "unknown-role", path } },
            },
          ],
        });
      }
    });

    it("refuses when the accepted image cannot be read: nothing proves the rule was there", async () => {
      for (const unread of [
        async () => null,
        async () => {
          throw new Error("store fault");
        },
      ] satisfies ProjectAcceptedEntitiesReadV1[]) {
        const { result } = await assessed('{ role: "finance" }', [], "ready", unread);
        expect(result).toMatchObject({
          kind: "refused",
          diagnostics: [{ code: "KST_COLLECTION_ACCESS_INVALID" }],
        });
      }
    });

    it("reads the accepted image only for a candidate naming an unlisted role", async () => {
      const read = vi.fn(accepted);
      await assessed('{ role: "staff" }', ["staff"], "ready", read);
      await assessed('{ role: "admin" }', [], "ready", read);
      expect(read).not.toHaveBeenCalled();
    });
  });

  it("does not read a candidate an earlier stage refused", async () => {
    const answer = { kind: "refused", diagnostics: [] };
    const delegate = { assess: vi.fn(async () => answer), commit: vi.fn() };
    const preparedPreviewMaterial = vi.fn();
    const authoring = refuseUndeclaredAccessRolesV1({
      host: { authoring: delegate, preparedPreviewMaterial } as never,
      declaredRoles: [],
    });
    expect(await authoring.assess({} as never, undefined as never)).toBe(answer);
    expect(preparedPreviewMaterial).not.toHaveBeenCalled();
  });
});
