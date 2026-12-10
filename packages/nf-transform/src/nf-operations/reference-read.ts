/**
 * The reference read: the project
 * reference analysis of one binding (`projectReferencesV1`) as the agent reads it before a
 * refactor, each site with its module, line, line text, kind and nearest named owner. The target
 * resolves as `rename` resolves its own (`renameTarget`), so the proven `renamed` sites are
 * exactly the sites a rename of the same binding changes, and the unproven sites are the ones that
 * refuse it.
 */
import { nodeAtPath } from "@karst/nf-core";
import {
  ComponentDecl,
  FuncDecl,
  InlineServerCallableDecl,
  InterfaceDecl,
  TypeAliasDecl,
  VarDecl,
} from "@karst/nf-core/nodes";

import type { NormFile } from "../project";
import { isImportNode } from "./imports";
import {
  nfSiteLineTextV1,
  nfSiteLineV1,
  projectReferencesV1,
  type NfBindingRefV1,
  type NfReferenceSiteKindV1,
  type NfUnprovenReasonV1,
} from "./project-references";
import { renameTarget } from "./rename";
import { declaredNames } from "./scope";
import { statementsOf, type Path, type Plain } from "./tree";

/** The longest line text a site carries. */
export const NF_REFERENCE_LINE_TEXT_CHARS_V1 = 160;

export interface NfReadSiteV1 {
  readonly path: string;
  /** 1-based; 0 when the module has no authenticated source. */
  readonly line: number;
  /** The source line, trimmed and cut at {@link NF_REFERENCE_LINE_TEXT_CHARS_V1}; empty without source. */
  readonly text: string;
  /** The nearest enclosing function, component or declaration that has a name; absent at module scope. */
  readonly owner?: string;
}

export interface NfReadProvenSiteV1 extends NfReadSiteV1 {
  readonly kind: NfReferenceSiteKindV1;
  /** The use is spelled with the binding's name and changes with a rename. */
  readonly renamed: boolean;
  /** A prop read of a parameter local or `<For>` binder. */
  readonly prop?: true;
}

export interface NfReadUnprovenSiteV1 extends NfReadSiteV1 {
  readonly reason: NfUnprovenReasonV1;
}

/**
 * - `request`: the request names no binding (a bare `collection(…)` statement, a parameter the
 *   function lacks); `field` is the request field at fault.
 * - `missing`: the module has no declaration of the name.
 */
export type NfReferenceReadV1 =
  | {
      readonly kind: "read";
      readonly name: string;
      readonly parameter?: string;
      /** Every proven use, in module path order, then line order. */
      readonly sites: readonly NfReadProvenSiteV1[];
      readonly unproven: readonly NfReadUnprovenSiteV1[];
    }
  | {
      readonly kind: "refused";
      readonly reason: "request" | "missing";
      readonly field: string;
      readonly message: string;
    };

class ReadRefusal extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

/** Reads the references of a module-scope declaration's binding, or of one of its parameters. */
export function nfReferenceReadV1(input: {
  readonly files: readonly NormFile[];
  /** The declaring module's path. */
  readonly module: string;
  /**
   * The binding's name; the declaring statement is the one that declares it (its value declaration
   * when it is declared as both a value and a type), or `statement` when given.
   */
  readonly name: string;
  /** The declaring statement's index in the module, when the caller knows it. */
  readonly statement?: number;
  /** A parameter of the declared function or component, instead of the declaration itself. */
  readonly parameter?: string;
}): NfReferenceReadV1 {
  const file = input.files.find((candidate) => candidate.path === input.module);
  if (file === undefined)
    return {
      kind: "refused",
      reason: "missing",
      field: "node",
      message: `no module ${input.module}`,
    };
  const root = file.nf as Plain;
  const statements = statementsOf(root);
  const declares = (statement: Plain) =>
    !isImportNode(statement) && declaredNames(statement).includes(input.name);
  // A name declared as both a value and a type names its value declaration, as the roster's
  // declaration ref and a `decl:` node do.
  const valueIndex = statements.findIndex(
    (statement) =>
      declares(statement) && !TypeAliasDecl.is(statement) && !InterfaceDecl.is(statement),
  );
  const index = input.statement ?? (valueIndex >= 0 ? valueIndex : statements.findIndex(declares));
  if (index < 0 || statements[index] === undefined) {
    return {
      kind: "refused",
      reason: "missing",
      field: "node",
      message: `${input.module} declares no ${input.name}`,
    };
  }
  let binding: NfBindingRefV1;
  try {
    binding = renameTarget(
      { path: file.path, root },
      [index],
      input.parameter === undefined ? { binding: input.name } : { parameter: input.parameter },
      (field, message) => {
        throw new ReadRefusal(field, message);
      },
      (_reason, detail) => {
        throw new ReadRefusal(input.parameter === undefined ? "node" : "parameter", detail);
      },
    ).binding;
  } catch (error) {
    if (error instanceof ReadRefusal)
      return { kind: "refused", reason: "request", field: error.field, message: error.message };
    throw error;
  }

  const fileAt = new Map(input.files.map((candidate) => [candidate.path, candidate]));
  const references = projectReferencesV1({ files: input.files, target: binding });
  const place = (path: string, occurrence: Path): NfReadSiteV1 => {
    const source = fileAt.get(path);
    const text = nfSiteLineTextV1(source, occurrence)?.trim() ?? "";
    const owner = ownerOf(source!.nf as Plain, occurrence);
    return {
      path,
      line: nfSiteLineV1(source, occurrence),
      text:
        text.length > NF_REFERENCE_LINE_TEXT_CHARS_V1
          ? `${text.slice(0, NF_REFERENCE_LINE_TEXT_CHARS_V1 - 1)}…`
          : text,
      ...(owner === undefined ? {} : { owner }),
    };
  };
  const order = (left: NfReadSiteV1, right: NfReadSiteV1) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : left.line - right.line;
  return {
    kind: "read",
    name: binding.name,
    ...(input.parameter === undefined ? {} : { parameter: input.parameter }),
    sites: references.sites
      .map((site): NfReadProvenSiteV1 => ({
        ...place(site.path, site.occurrence),
        kind: site.kind,
        renamed: site.renamed,
        ...(site.prop === true ? { prop: true as const } : {}),
      }))
      .sort(order),
    unproven: references.unproven
      .map((site): NfReadUnprovenSiteV1 => ({
        ...place(site.path, site.occurrence),
        reason: site.reason,
      }))
      .sort(order),
  };
}

/** The first name of the nearest function, component or `const` that encloses `occurrence`. */
function ownerOf(root: Plain, occurrence: Path): string | undefined {
  for (let depth = occurrence.length - 1; depth >= 1; depth -= 1) {
    const node = nodeAtPath(root, occurrence.slice(0, depth)) as Plain;
    if (
      !FuncDecl.is(node) &&
      !ComponentDecl.is(node) &&
      !InlineServerCallableDecl.is(node) &&
      !VarDecl.is(node)
    )
      continue;
    const name = declaredNames(node)[0];
    if (name !== undefined) return name;
  }
  return undefined;
}
