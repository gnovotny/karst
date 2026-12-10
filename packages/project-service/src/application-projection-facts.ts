/**
 * Helm's element facts, catalog reads and move checks behind
 * `/__karst/application/{element,catalog,check}`: reads at the accepted head under the Helm
 * projection attachment key, whose draft these reads never change, so the observation is the
 * accepted head.
 *
 * - An element read observes the head, resolves the address against its roster (another roster's
 *   address refuses KST_SOURCE_TARGET_STALE) and reads the element's facts from the project catalog session the
 *   classifier opens at that basis (a fragment refuses KST_SOURCE_OPERATION_INAPPLICABLE `jsx-form`). It adds what the
 *   facts lack: the instance the element mounts, its holder's address, and the signature of the
 *   declaration a `project` or `unknown` tag names, from the observation's source facts. Its local
 *   preview slots are the element's literals when the served release at that basis issued
 *   the module's unit from the source module itself: the unit's `moduleId` is the source NF root id,
 *   which a module the inline-server or file-routes view rewrote does not keep. Source directives
 *   are not authority: a module the release did not issue has none.
 * - A catalog read is the host's `templates`, instance or assembly read at that basis. The list
 *   is the session's, whose templates carry the placements the filler admits for them; a recipe
 *   read derives the application at the accepted head, so it is the host's `templates` read.
 *
 * - A check takes a `jsx.move` entry and the basis a write would send it at. A basis that is not
 *   the observed head refuses KST_SOURCE_TARGET_STALE `expected-hash`, as the write does; the entry's addresses
 *   resolve against the head's roster as `application_write` resolves them (one that is gone
 *   refuses KST_SOURCE_TARGET_STALE `unknown-roster`), are grouped into the `nf-edit` the write would plan, and run
 *   once through the session's `check`: the executor and the host guards, without preparing,
 *   type checking or saving. It takes no writer hold: the verdict is bound to the basis.
 *
 * Element and catalog replies answer the browser, not the model, so they are served whole: the
 * model's MCP result bound does not apply to them.
 */
import type { AuthoredSiteAddress } from "@karst/atlas";
import { sourceSignatureForRowV1, type SourceFactsV1 } from "@karst/authoring-surface/source-facts";
import type {
  SourceTargetBasisV1,
  SourceTargetCatalogAssemblyV1,
  SourceTargetCatalogInstanceReadV1,
} from "@karst/authoring-surface/source-target-contract";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import type {
  ApplicationNfOperationV1,
  ApplicationNfEditEntryV1,
  ApplicationOperationV1,
} from "@karst/authoring-surface/application-projection-contract";
import type {
  ApplicationCatalogParamV1,
  ApplicationCatalogQueryV1,
  ApplicationCatalogResultV1,
  ApplicationCatalogTemplateV1,
  ApplicationElementFactsV1,
  ApplicationProjectionCatalogReplyV1,
  ApplicationProjectionCheckReplyV1,
  ApplicationProjectionDiagnosticV1,
  ApplicationProjectionElementReplyV1,
  ApplicationProjectionRefusalV1,
} from "@karst/helm/projection-protocol";
import {
  applicationRosterRowHandleV1,
  resolveApplicationElementAddressV1,
  resolveApplicationNfOperationV1,
  type ApplicationSiteRefusalV1,
} from "./application-projection-sites.js";
import { groupApplicationNfOperationsV1 } from "./application-write.js";
import { canonicalJson } from "./atomic-store.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import type {
  ProgramTemplateFillValueV1,
  ProjectTemplateFillerV1,
} from "./program-template-fill.js";
import { recipeSummaryV1 } from "./recipe-expansion.js";
import { LIBRARY_RECIPE_RECORDS } from "@karst/authoring-surface/recipes";
import type {
  SourceElementFactsV1,
  SourceElementLiteralSlotV1,
  SourceStatementSiteV1,
} from "./source-element-edit.js";
import { shapeError } from "./application-projection-codecs.js";

const PROJECT = Object.freeze({ kind: "project" as const });

type Reply<T> = T | ApplicationProjectionRefusalV1;

/** A check's owned body: a project basis and one `jsx.move` entry as `application_write` owns it. */
export interface ApplicationProjectionCheckV1 {
  readonly basis: SourceTargetBasisV1;
  readonly operation: Extract<ApplicationNfOperationV1, { readonly kind: "jsx.move" }>;
}

/** The unit a release issued for one module path. */
interface ApplicationServedUnitV1 {
  readonly unitId: string;
  readonly moduleId: string;
}

/**
 * The unit the served release issued for `path` when that release serves `basis`;
 * undefined when it serves another basis or issued no unit for the path.
 */
export type ApplicationServedUnitPortV1 = (
  basis: Extract<SourceTargetBasisV1, { readonly kind: "project" }>["snapshot"],
  path: string,
) => ApplicationServedUnitV1 | undefined;

export interface ApplicationProjectionFactsPortV1 {
  element(address: AuthoredSiteAddress): Promise<Reply<ApplicationProjectionElementReplyV1>>;
  catalog(query: ApplicationCatalogQueryV1): Promise<Reply<ApplicationProjectionCatalogReplyV1>>;
  check(check: ApplicationProjectionCheckV1): Promise<Reply<ApplicationProjectionCheckReplyV1>>;
}

const systemFault = (message: string, reason: string) =>
  Object.assign(new Error(message), {
    code: "KST_INTERNAL_FAULT",
    fault: "system" as const,
    repair: { id: "report-system-fault", params: { reason } },
  });
const refusal = (
  diagnostics: readonly ApplicationProjectionDiagnosticV1[],
  basis?: SourceTargetBasisV1,
): ApplicationProjectionRefusalV1 =>
  Object.freeze({
    revision: 1,
    outcome: "refused",
    diagnostics,
    ...(basis === undefined ? {} : { basis }),
  });
/** KST_SOURCE_TARGET_STALE: an address the observed head's roster does not hold, under `prefix`. */
const staleAddress = (
  stale: Extract<ApplicationSiteRefusalV1, { readonly kind: "stale" }>,
  prefix = "",
): ApplicationProjectionDiagnosticV1 => ({
  code: "KST_SOURCE_TARGET_STALE",
  fault: "user",
  message: `${prefix}${stale.message}`,
  repair: {
    id: "reread-source-basis",
    params: { reason: stale.reason },
  },
});

/**
 * The served facts of `facts`: node handles become the basis roster's addresses, the definition's
 * signature comes from the observation's source facts, and `slots` carry the served unit's ids.
 */
function servedFacts(
  address: AuthoredSiteAddress,
  facts: SourceElementFactsV1,
  references: { readonly mount?: string; readonly definition?: SourceStatementSiteV1 },
  semantic: SourceFactsV1,
  slots: ApplicationElementFactsV1["slots"],
): ApplicationElementFactsV1 {
  const { roster } = semantic;
  let holder: ApplicationElementFactsV1["holder"] = { kind: "other" };
  if (facts.holder.kind !== "other") {
    const { path, id, occurrence } = facts.holder.parent;
    const row = roster.rows.find((candidate) => {
      if (candidate.kind !== "element" || candidate.contentId !== id) return false;
      const handle = applicationRosterRowHandleV1(candidate);
      return (
        handle.path === path &&
        handle.occurrence.length === occurrence.length &&
        handle.occurrence.every((index, at) => index === occurrence[at])
      );
    });
    // Every JSX element and fragment of the basis is a roster element row.
    if (row === undefined)
      throw new Error(`the holder of an element in ${path} is not an element row of its roster`);
    holder = { kind: facts.holder.kind, parent: { rosterId: roster.rosterId, ref: row.ref } };
  }
  let definition: ApplicationElementFactsV1["definition"];
  const site = references.definition;
  if (site !== undefined && (facts.tag.kind === "project" || facts.tag.kind === "unknown")) {
    const fact = semantic.rows.find(
      (candidate) =>
        candidate.row.kind === "declaration" &&
        candidate.coverage.path === site.path &&
        candidate.row.occurrencePath.length === 1 &&
        candidate.row.occurrencePath[0]!.index === site.statement,
    );
    // A declaration with a signature binds one name: a pattern binding has none.
    const signature = fact === undefined ? undefined : sourceSignatureForRowV1(semantic, fact);
    const declared = fact?.row.kind === "declaration" ? fact.row.declarations[0] : undefined;
    const name = facts.tag.kind === "project" ? facts.tag.component.name : declared?.localName;
    if (signature !== undefined && name !== undefined)
      definition = { path: site.path, name, signature };
  }
  return Object.freeze({
    address,
    tag: facts.tag,
    attributes: facts.attributes,
    spread: facts.spread,
    content: facts.content,
    holder,
    ...(facts.repeating === undefined ? {} : { repeating: { itemRoot: facts.repeating.itemRoot } }),
    ...(facts.instance === undefined ? {} : { instance: facts.instance }),
    ...(references.mount === undefined ? {} : { mount: references.mount }),
    writable: facts.writable,
    executor: facts.executor,
    renderScope: facts.renderScope,
    ...(definition === undefined ? {} : { definition }),
    slots,
  });
}

/**
 * `literals` as slots of `served`, the unit the served release issued for their module; none
 * without one, or when its `moduleId` is not the source module's NF root id `moduleId`.
 */
function servedSlots(
  literals: { readonly moduleId: string; readonly slots: readonly SourceElementLiteralSlotV1[] },
  served: ApplicationServedUnitV1 | undefined,
): ApplicationElementFactsV1["slots"] {
  if (served === undefined || served.moduleId !== literals.moduleId) return [];
  return literals.slots.map((slot) => ({
    ...slot,
    moduleId: served.moduleId,
    unitId: served.unitId,
  }));
}

export function createApplicationProjectionFactsV1(input: {
  readonly host: SourceTargetToolHostV1;
  /** Helm's projection attachment key: its draft is clean, so it observes the accepted head. */
  readonly attachmentKey: string;
  readonly templates: () => Pick<ProjectTemplateFillerV1, "catalog"> | undefined;
  /** The served release's units; absent, no element carries slots. */
  readonly servedUnit?: ApplicationServedUnitPortV1;
}): ApplicationProjectionFactsPortV1 {
  const { host, attachmentKey } = input;
  /** The accepted head and the project catalog filler that opens a session at exactly its basis. */
  const observe = async () => {
    const filler = input.templates();
    if (filler === undefined)
      throw systemFault("This host serves no project template catalog", "project-templates");
    const observed = await host.observe(PROJECT, attachmentKey, "accepted");
    if (observed.basis.kind !== "project")
      throw systemFault("The project target observed a program basis", "helm-projection");
    const { snapshot } = observed.basis;
    return { observed, snapshot, session: () => filler.catalog({ kind: "project", snapshot }) };
  };
  const open = async () => {
    const { observed, snapshot, session } = await observe();
    return { observed, snapshot, session: await session() };
  };
  const catalogReply = (
    basis: ApplicationProjectionCatalogReplyV1["basis"],
    result: ApplicationCatalogResultV1,
  ): ApplicationProjectionCatalogReplyV1 =>
    Object.freeze({ revision: 1, outcome: "catalog", basis, result });
  const port: ApplicationProjectionFactsPortV1 = {
    async element(address) {
      const { observed, snapshot, session } = await open();
      if (observed.semanticUnavailable !== undefined)
        return refusal([observed.semanticUnavailable]);
      const semantic = observed.semantic;
      if (semantic === undefined)
        throw systemFault("The accepted head has no source facts", "helm-projection");
      const resolved = resolveApplicationElementAddressV1(semantic.roster, address);
      if (resolved.kind === "stale") return refusal([staleAddress(resolved)]);
      if (resolved.kind === "wrong-kind")
        throw shapeError(resolved.message, "address", "an element address");
      if ("kind" in session) return refusal(session.diagnostics);
      const read = session.elementFacts(resolved.element);
      if (read.kind === "refused") return refusal(read.diagnostics);
      const references = session.elementReferences(resolved.element);
      if (references.kind === "refused") return refusal(references.diagnostics);
      const literals = session.elementLiterals(resolved.element);
      if (literals.kind === "refused") return refusal(literals.diagnostics);
      const slots = servedSlots(literals, input.servedUnit?.(snapshot, resolved.element.path));
      let element: ApplicationElementFactsV1;
      try {
        element = servedFacts(address, read.facts, references, semantic, slots);
      } catch (error) {
        throw systemFault(
          `The element facts could not be served: ${errorDetail(error)}`,
          "helm-projection",
        );
      }
      return Object.freeze({ revision: 1, outcome: "element", basis: observed.basis, element });
    },
    async catalog(query) {
      if (query.kind === "read-recipe") {
        if (host.templates === undefined)
          throw systemFault("This host serves no template catalog", "templates-unavailable");
        const observed = await host.templates(PROJECT, {
          attachmentKey,
          query: {
            kind: "read-recipe",
            recipe: query.recipe,
            ...(query.params === undefined ? {} : { params: query.params }),
          },
        });
        const { result } = observed;
        if (result.kind === "refused") return refusal(result.diagnostics);
        if (result.kind !== "recipe")
          throw systemFault(`A recipe read returned ${result.kind}`, "helm-projection");
        const { recipe, description, area, params, entries, keys, diagnostics } = result;
        // The contract types a read's views opaquely; they are `RecipeReadV1`'s.
        return catalogReply(observed.basis, {
          kind: "recipe",
          recipe,
          description,
          area,
          params: params as readonly ApplicationCatalogParamV1[],
          diagnostics,
          ...(entries === undefined
            ? {}
            : { entries: entries as readonly ApplicationOperationV1[], keys: keys! }),
        });
      }
      const { observed, session } = await open();
      if ("kind" in session) return refusal(session.diagnostics);
      switch (query.kind) {
        case "list": {
          const listed = session.list();
          if (listed.kind === "refused") return refusal(listed.diagnostics);
          // A row names only its required slots, which the palette asks for; a read serves a
          // template's whole slot list.
          const templates = listed.templates.map(
            ({ slots, ...row }, index): ApplicationCatalogTemplateV1 => ({
              ...row,
              requiredSlots: slots.filter((slot) => slot.required).map((slot) => slot.id),
              ...listed.placements[index]!,
            }),
          );
          return catalogReply(observed.basis, {
            kind: "listed",
            templates,
            blueprints: listed.blueprints,
            recipes: LIBRARY_RECIPE_RECORDS.map(recipeSummaryV1),
            diagnostics: listed.diagnostics,
          });
        }
        case "read": {
          const read = session.read(
            query.template,
            (query.fills ?? {}) as Readonly<Record<string, ProgramTemplateFillValueV1>>,
          );
          if (read.kind === "refused") return refusal(read.diagnostics);
          const { template, description, collection, page, slots, diagnostics } = read;
          return catalogReply(observed.basis, {
            kind: "read",
            template,
            description,
            slots,
            diagnostics,
            ...(collection === undefined ? {} : { collection }),
            ...(page === undefined ? {} : { page }),
          });
        }
        case "read-blueprint": {
          const read = await session.readBlueprint(query.blueprint, query.params ?? {});
          if (read.kind === "refused") return refusal(read.diagnostics);
          const { blueprint, description, params, parts, targets, diagnostics } = read;
          return catalogReply(observed.basis, {
            kind: "blueprint",
            blueprint,
            description,
            params,
            parts,
            targets,
            diagnostics,
          });
        }
        case "instance":
        case "assembly": {
          const read = session.instances(
            query.kind === "instance"
              ? { kind: "read", id: query.id }
              : { kind: "assembly-read", id: query.id },
          );
          if (read.kind === "refused") return refusal(read.diagnostics);
          if (read.kind === "read")
            return catalogReply(observed.basis, {
              kind: "instance",
              instance: read.instance as SourceTargetCatalogInstanceReadV1,
            });
          if (read.kind === "assembly")
            return catalogReply(observed.basis, {
              kind: "assembly",
              assembly: read.assembly as SourceTargetCatalogAssemblyV1,
            });
          throw systemFault(
            `A catalog ${query.kind} read returned ${read.kind}`,
            "helm-projection",
          );
        }
      }
    },
    async check({ basis, operation }) {
      const { observed, session: opened } = await observe();
      const head = observed.basis;
      if (canonicalJson(basis) !== canonicalJson(head)) {
        return refusal(
          [
            {
              code: "KST_SOURCE_TARGET_STALE",
              fault: "user",
              message: "The project basis moved; reread before editing",
              repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
            },
          ],
          head,
        );
      }
      if (observed.semanticUnavailable !== undefined)
        return refusal([observed.semanticUnavailable], head);
      if (observed.semantic === undefined)
        throw systemFault("The accepted head has no source facts", "helm-projection");
      const resolved = resolveApplicationNfOperationV1(
        { roster: observed.semantic.roster },
        operation,
      );
      if (resolved.kind === "stale")
        return refusal([staleAddress(resolved, `operation.${resolved.field}: `)], head);
      if (resolved.kind === "wrong-kind")
        throw shapeError(
          `operation.${resolved.field}: ${resolved.message}`,
          `operation.${resolved.field}`,
          "an element address",
        );
      // The write groups each move into its own `nf-edit`; the check runs that edit.
      const grouped = groupApplicationNfOperationsV1([resolved.operation]);
      if (grouped.kind === "refused") return refusal(grouped.diagnostics, head);
      const session = await opened();
      if ("kind" in session) return refusal(session.diagnostics, head);
      const checked = await session.check({
        nfEdit: (grouped.entries[0] as ApplicationNfEditEntryV1).nfEdit,
      });
      return checked.kind === "refused"
        ? refusal(checked.diagnostics, head)
        : Object.freeze({ revision: 1, outcome: "ok", basis: head });
    },
  };
  return Object.freeze(port);
}
