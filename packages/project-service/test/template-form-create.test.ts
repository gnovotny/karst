import { describe, expect, it } from "vitest";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import { ownProgramId } from "@karst/authoring-surface/program-id";
import type { ProgramService } from "../src/program-service";
import { createTemplateFormV1 } from "../src/template-form-create";

type Mutated = Awaited<ReturnType<SourceTargetToolHostV1["mutate"]>>;
type Applied = Awaited<ReturnType<ProgramService["applyTemplateFillSet"]>>;

const basis = ownProgramId("form-basis");
const entry = `karst-programs/${basis}/form.tsx`;
const context = { invocationId: "call-1" } as unknown as ToolInvocationContextV1;
const request = { template: "Form", result: "{ name: string }", fills: {} } as const;
const gateRow = {
  code: "KST_PROGRAM_SAVE_UNSETTLED",
  fault: "system",
  message: "save unknown",
  repair: { id: "retry-program-save", params: {} },
} as const;
const applied = (paths = [entry]) =>
  ({
    kind: "applied",
    files: paths.map((path) => ({ path, source: "export default () => null;" })),
  }) as unknown as Applied;
const mutated = (status: string, diagnostics: readonly object[] = []) =>
  ({ status, target: { kind: "program", programId: "form-1" }, diagnostics }) as unknown as Mutated;

/**
 * `createTemplateFormV1` over fakes. `mutate` answers the create; `mints` says the host minted
 * `form-1` for the invocation before it answered or threw.
 */
function create(mutate: () => Promise<Mutated>, options: { mints?: boolean; fill?: Applied } = {}) {
  const discarded: string[] = [];
  const run = createTemplateFormV1({
    basisId: async () => basis,
    fill: async () => options.fill ?? applied(),
    mutate,
    minted: (invocationId) =>
      options.mints !== false && invocationId === context.invocationId ? "form-1" : undefined,
    discard: async (programId) => {
      discarded.push(programId);
    },
  });
  return { discarded, result: run(request, context) };
}

describe("createTemplateFormV1", () => {
  it("answers created for a saved create and discards nothing", async () => {
    const { discarded, result } = create(async () => mutated("saved"));
    expect(await result).toEqual({ status: "created", programId: "form-1" });
    expect(discarded).toEqual([]);
  });

  it.each(["drafted", "refused", "uncertain"])(
    "discards the program a %s create minted and returns refused without it",
    async (status) => {
      const { discarded, result } = create(async () => mutated(status, [gateRow]));
      const answer = await result;
      expect(answer).toMatchObject({
        status: "refused",
        diagnostics: [{ code: "KST_PROGRAM_SAVE_UNSETTLED" }],
      });
      expect(answer).not.toHaveProperty("programId");
      expect(discarded).toEqual(["form-1"]);
    },
  );

  it("throws for a create that did not save with no diagnostic, after discarding it", async () => {
    const { discarded, result } = create(async () => mutated("refused"));
    await expect(result).rejects.toThrow("ended refused with no diagnostic");
    expect(discarded).toEqual(["form-1"]);
  });

  it("discards what a coded host throw after the mint left and returns its refusal", async () => {
    const { discarded, result } = create(async () => {
      const { message: _, ...coded } = gateRow;
      throw Object.assign(new Error("owner unavailable"), coded);
    });
    expect(await result).toEqual({
      status: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_PROGRAM_SAVE_UNSETTLED",
          message: "owner unavailable",
        }),
      ],
    });
    expect(discarded).toEqual(["form-1"]);
  });

  it("discards what an uncoded host throw after the mint left and rethrows it", async () => {
    const thrown = new Error("coordinator broke");
    const { discarded, result } = create(async () => {
      throw thrown;
    });
    await expect(result).rejects.toBe(thrown);
    expect(discarded).toEqual(["form-1"]);
  });

  it("discards nothing for a coded host refusal before the mint", async () => {
    const { discarded, result } = create(
      async () => {
        throw Object.assign(new Error("not a source edit"), {
          code: "KST_SOURCE_REQUEST_INVALID",
          fault: "user",
          repair: {
            id: "fix-source-request",
            params: { component: "source-target", reason: "request-shape" },
          },
        });
      },
      { mints: false },
    );
    expect(await result).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
    expect(discarded).toEqual([]);
  });

  it("throws, creating nothing, when the fill wrote a module besides its entry", async () => {
    let created = false;
    const { discarded, result } = create(
      async () => {
        created = true;
        return mutated("saved");
      },
      { fill: applied([entry, `karst-programs/${basis}/extra.tsx`]) },
    );
    await expect(result).rejects.toThrow("modules other than its entry");
    expect(created).toBe(false);
    expect(discarded).toEqual([]);
  });
});
