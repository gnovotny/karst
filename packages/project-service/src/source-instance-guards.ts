/**
 * The template instance guards a refactor owes over the instance seals and the bindings catalog
 * records name. Apart from `source-element-edit.ts` because they read `catalog-instance.ts`, which
 * serving's element reads do not load.
 */
import type { NormFile } from "@karst/nf-transform";
import type {
  NfEditedSiteV1,
  NfOperationResultV1,
  NfRefactorOperationV1,
} from "@karst/nf-transform/nf-operations";
import {
  catalogInstanceSealsV1,
  catalogRecordNamesV1,
  type CatalogOwnedDeclarationV1,
} from "./catalog-instance.js";
import {
  sourceInstanceGuardV1,
  sourceMovedDeclarationGuardV1,
  sourceRecordReferenceRefusalV1,
  type SourceInstanceTouchV1,
} from "./source-element-edit.js";

type Diagnostic = NonNullable<ReturnType<typeof sourceMovedDeclarationGuardV1>>;

/**
 * KST_EDIT_INSIDE_TEMPLATE_INSTANCE `reads`: a template instance whose seal on
 * `candidate` differs from its seal on the basis `files`, clean or already diverged. A refactor
 * changes a seal without an edited site in a member when a member reads the renamed binding
 * through an aliased or default import or a `const` alias: the seal records the resolved binding.
 * An instance `candidate` no longer holds counts as changed.
 */
export function sourceInstanceReadsGuardV1(
  files: readonly NormFile[],
  candidate: readonly NormFile[],
): Diagnostic | undefined {
  const before = catalogInstanceSealsV1(files);
  if (before.size === 0) return undefined;
  const after = catalogInstanceSealsV1(candidate);
  for (const [instance, { seal, path, name }] of before) {
    if (after.get(instance)?.seal === seal) continue;
    return {
      code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
      fault: "user",
      message:
        `The change alters a binding template instance ${instance} (${name} in ${path}) reads through an alias, so it would change the instance's code, which refactors do not. ` +
        "Remove those reads from the instance first (change a slot of the instance, or detach it), or leave the change",
      repair: { id: "edit-template-instance", params: { instance, path, name, reason: "reads" } },
    };
  }
  return undefined;
}

/** A refactor site's `change` as the site rule reads it. */
const refactorTouch = (change: NfEditedSiteV1["change"]): SourceInstanceTouchV1 =>
  change.kind === "attribute" ? { kind: "attribute", name: change.name } : { kind: change.kind };

/**
 * The template instance checks an applied refactor operation owes,
 * first refusal first: KST_EDIT_INSIDE_TEMPLATE_INSTANCE by the site rule (`sourceInstanceGuardV1`) for each basis
 * node the operation edits (`result.sites`); for `component.extract`, the declarations it carried
 * (`sourceMovedDeclarationGuardV1`) and KST_SOURCE_OPERATION_INAPPLICABLE `record-reference` for each it moved to another
 * module; then KST_EDIT_INSIDE_TEMPLATE_INSTANCE `reads` for a seal the candidate changes. `files` is the basis the
 * operation was applied to, `candidate` the result; `index` is the request entry.
 */
export function sourceRefactorInstanceGuardV1(input: {
  readonly files: readonly NormFile[];
  readonly candidate: readonly NormFile[];
  readonly owned: readonly CatalogOwnedDeclarationV1[];
  readonly operation: NfRefactorOperationV1;
  readonly result: NfOperationResultV1;
  readonly index: number;
}): Diagnostic | undefined {
  const site = sourceInstanceGuardV1(input.files, input.owned);
  for (const row of input.result.sites ?? []) {
    const refused = site(row, refactorTouch(row.change));
    if (refused !== undefined) return refused;
  }
  if (input.operation.kind === "component.extract") {
    const carried = sourceMovedDeclarationGuardV1({
      files: input.files,
      owned: input.owned,
      results: [input.result],
    });
    if (carried !== undefined) return carried;
    const moved = (input.result.declarations ?? [])
      .filter((row) => row.change === "moved" && row.from !== row.to)
      .map((row) => ({ path: row.from, name: row.name }));
    const named =
      moved.length === 0
        ? undefined
        : sourceRecordReferenceRefusalV1({
            names: catalogRecordNamesV1(input.files),
            bindings: moved,
            index: input.index,
            operation: input.operation.kind,
          });
    if (named !== undefined) return named;
  }
  return sourceInstanceReadsGuardV1(input.files, input.candidate);
}
