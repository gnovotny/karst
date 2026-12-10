/**
 * `await_program`'s template shape: one call fills a `Form` or `Wizard` and creates it as an
 * unnamed ephemeral program.
 *
 * Problem: an agent-made form took three mutations (a placeholder source edit, `instance.create`,
 * then an entry source edit), and they cannot share one invocation. So the fill runs first and
 * saves nothing: `applyTemplateFillSet` at a null head and empty source on a minted, unused
 * Program ID, placed as its module's default export, so the filled component is the program's
 * entry. One unnamed ephemeral `source_edit` create then writes that module through the source
 * target host the agent's own creates use, which records the asking conversation as the creator,
 * so the form ends after its last question. It saves even in a classifier handoff's draft-only
 * turn (`saveDirectly`), leaving the mode held.
 *
 * A fill refusal creates nothing. A create that does not save, uncertain included, or that throws
 * discards the program its invocation minted: an unnamed create has no recovery identity, and the
 * host can throw after it minted (an owner read, the coordinator), not only before.
 */
import { serveRegisteredDiagnosticV1 } from "@karst/authoring-surface/final-authoring-surface";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { TemplateFillRequestError } from "@karst/nf-transform";
import type { ProgramService } from "./program-service.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import type { ProgramTemplateFillValueV1 } from "./program-template-fill.js";
import type { TemplateFormCreatedV1, TemplateFormRequestV1 } from "./program-questions.js";

const refusal = (code: string, message: string, id: string, params: Record<string, unknown>) =>
  Object.freeze({
    code,
    fault: "user" as const,
    message,
    repair: Object.freeze({ id, params: Object.freeze(params) }),
  });
/** Served as a source tool serves its result's rows. */
const refused = (diagnostics: readonly GateDiagnostic[]): TemplateFormCreatedV1 =>
  Object.freeze({
    status: "refused",
    diagnostics: Object.freeze(diagnostics.map(serveRegisteredDiagnosticV1)),
  });

export function createTemplateFormV1(ports: {
  /** A Program ID nothing holds: the fill's basis, never created. */
  readonly basisId: (hint: string) => Promise<ProgramId>;
  readonly fill: ProgramService["applyTemplateFillSet"];
  /** The outer source target host's `mutate`, which records an unnamed create's creator. */
  readonly mutate: SourceTargetToolHostV1["mutate"];
  /** The program create invocation `invocationId` minted, if any. */
  readonly minted: (invocationId: string) => string | undefined;
  /** Ends a minted program; never throws. */
  readonly discard: (programId: string) => Promise<void>;
}) {
  return async (
    request: TemplateFormRequestV1,
    context: ToolInvocationContextV1,
  ): Promise<TemplateFormCreatedV1> => {
    const slug = request.template.toLowerCase();
    const basis = await ports.basisId(slug);
    const path = `karst-programs/${basis}/${slug}.tsx`;
    let applied: Awaited<ReturnType<ProgramService["applyTemplateFillSet"]>>;
    try {
      applied = await ports.fill({
        programId: basis,
        expectedHead: null,
        source: [],
        fills: [
          {
            template: { library: request.template },
            fills: {
              ...(request.fills as Readonly<Record<string, ProgramTemplateFillValueV1>>),
              result: { kind: "literal", value: request.result },
            },
            placement: { kind: "module", path, export: "default" },
          },
        ],
      });
    } catch (error) {
      if (!(error instanceof TemplateFillRequestError)) throw error;
      return refused([
        refusal("KST_SOURCE_REQUEST_INVALID", error.message, "fix-source-request", {
          component: "await_program",
          reason: "request-shape",
        }),
      ]);
    }
    if (applied.kind === "held")
      return refused(
        applied.missing.map((slot) =>
          refusal(
            "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
            `Template slot ${slot} is required and has no fill; no form was created`,
            "supply-template-slot",
            { slot },
          ),
        ),
      );
    if (applied.kind === "refused") return refused(applied.diagnostics);
    const [module] = applied.files;
    if (applied.files.length !== 1 || module?.path !== path)
      throw new Error("A template form's fill wrote modules other than its entry");
    let result: Awaited<ReturnType<SourceTargetToolHostV1["mutate"]>>;
    try {
      result = await ports.mutate(
        { kind: "program" },
        {
          context,
          basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              { kind: "write", path: `karst-programs/${slug}/${slug}.tsx`, source: module.source },
            ],
          },
          saveDirectly: true,
        },
      );
    } catch (error) {
      const minted = ports.minted(context.invocationId);
      if (minted !== undefined) await ports.discard(minted);
      const coded = error as Partial<GateDiagnostic> | null;
      if (typeof coded?.code !== "string" || coded.repair === undefined) throw error;
      return refused([
        {
          code: coded.code,
          fault: coded.fault ?? "user",
          message: (error as Error).message,
          repair: coded.repair,
        },
      ]);
    }
    const programId = result.target.kind === "program" ? result.target.programId : undefined;
    if (programId === undefined) throw new Error("A template form's create named no program");
    if (result.status === "saved") return Object.freeze({ status: "created", programId });
    // An end waits for a pending save and settles an uncertain one first (`program-lifetimes.ts`).
    await ports.discard(programId);
    if (result.diagnostics.length === 0)
      throw new Error(`A template form's create ended ${result.status} with no diagnostic`);
    return refused(result.diagnostics);
  };
}
