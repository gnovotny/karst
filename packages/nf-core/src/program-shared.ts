/**
 * Program rows shared by the client exchange (`nf-successor.ts`
 * `binding.program-client`), the program server envelope (`@karst/app-host`) and the
 * issuers (`@karst/project-service`). The program client envelope that first defined them is
 * gone: a mount receives a `nf-successor/6` message instead.
 *
 * Browser-safe: no Node imports.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import type { InterpreterOriginNfReaderV1 } from "@karst/atlas";

import {
  AsExpr,
  ComponentDecl,
  FuncDecl,
  ImportDecl,
  NamespaceImportDecl,
  NonNull,
  VarDecl,
} from "./generated/nodes.gen";
import type { NfExternalAbi, NfRecordView } from "./nf";
import type { NormNode } from "./node";
import { childAt, childCount } from "./schema/walk";

/**
 * The NF reads `@karst/atlas`'s `bindInterpreterUnitSourceOriginsV1` needs, which `program`
 * cannot import from this package (it is this package's dependency).
 */
export const INTERPRETER_ORIGIN_NF_READER: InterpreterOriginNfReaderV1<NormNode> = Object.freeze({
  childCount,
  childAt: (node: NormNode, index: number): NormNode => childAt(node, index),
  varDeclInit: (node: NormNode): NormNode | undefined =>
    VarDecl.is(node) ? VarDecl.init(node) : undefined,
  assertionOperand: (node: NormNode): NormNode => {
    if (AsExpr.is(node)) return AsExpr.operand(node);
    if (NonNull.is(node)) return NonNull.operand(node);
    throw new TypeError(`${node.kind} is not a type assertion`);
  },
  importBindings: (node: NormNode) => {
    if (NamespaceImportDecl.is(node)) {
      return [
        {
          local: NamespaceImportDecl.local(node),
          target: NamespaceImportDecl.target(node),
          imported: "*",
          value: NamespaceImportDecl.mode(node) === "value",
        },
      ];
    }
    if (!ImportDecl.is(node)) return [];
    const typeOnly = ImportDecl.typeOnly(node);
    return Array.from({ length: ImportDecl.bindingCount(node) }, (_, index) => ({
      local: ImportDecl.bindingLocal(node, index),
      target: ImportDecl.target(node),
      imported: ImportDecl.bindingImported(node, index),
      value: !typeOnly && ImportDecl.bindingMode(node, index) === "value",
    }));
  },
});

/** Exact accepted source occurrence (`AcceptedProjectRevisionSelectorV2`, service-owned). */
export interface ProgramAcceptedSelector {
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
}

/**
 * One external link of a program projection, resolved to its declaring
 * application module. `targetModulePath` is the canonical project source path
 * of the module that declares the export (not a served key); `exportName` is
 * that declaration's name. `abi` is `linked-call/1` for function and
 * component declarations and `live-value/1` for every other export,
 * bound live.
 */
export interface ProgramExportRosterRow {
  readonly importingModulePath: string;
  readonly localName: string;
  readonly targetModulePath: string;
  readonly exportName: string;
  readonly abi: NfExternalAbi;
}

/** Roster order: by (importingModulePath, localName), bytewise. */
export function compareProgramExportRosterRows(
  left: ProgramExportRosterRow,
  right: ProgramExportRosterRow,
): number {
  return (
    canonicalBytewiseCompare(left.importingModulePath, right.importingModulePath) ||
    canonicalBytewiseCompare(left.localName, right.localName)
  );
}

/**
 * Partition id of a client image's ESM partition: the one cold module that
 * owns every application declaration of that image.
 */
export const PROGRAM_CLIENT_IMAGE_PARTITION_ID = "esm" as const;

/**
 * The default mount entry of a client projection: the program entry whose
 * target declaration carries `defaultExport`, or null when no owned
 * declaration does. Assembly refuses more than one default export, or one
 * that is not a client component entry (KST_PROGRAM_CLIENT_ENTRY_INVALID), so the issuer never sends
 * either; a program that has either answers null here, and a mount that names
 * no entry then refuses KST_PROGRAM_CLIENT_ENTRY_INVALID instead of mounting by order.
 */
export function programClientDefaultEntryIdOf(
  program: Pick<NfRecordView, "modules" | "entries">,
): string | null {
  const defaults = program.modules.flatMap((module) =>
    module.body
      .filter((node) => node.defaultExport === true)
      // `defaultExport` is legal only on a FuncDecl or ComponentDecl.
      .map((node) => ({
        modulePath: module.path,
        localName: FuncDecl.is(node)
          ? FuncDecl.name(node)
          : ComponentDecl.is(node)
            ? ComponentDecl.name(node)
            : undefined,
      })),
  );
  if (defaults.length !== 1) return null;
  const only = defaults[0]!;
  return (
    program.entries.find(
      (candidate) =>
        candidate.target.modulePath === only.modulePath &&
        candidate.target.localName === only.localName,
    )?.entryId ?? null
  );
}
