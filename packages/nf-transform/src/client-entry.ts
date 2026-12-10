import { type DeclNode } from "@karst/nf-core";
import { ComponentDecl } from "@karst/nf-core/nodes";

/** One module statement the client entry may select. */
export interface ClientEntryCandidateV1<N extends DeclNode = DeclNode> {
  readonly path: string;
  readonly declaration: N;
}

/**
 * The entry module of a resolver call that names none; every entry resolver reads this one value.
 * A project session always names its configured entry (`karst.config.json` `entry`, default
 * `src/app.tsx`), so this value serves direct compiler callers only.
 */
export const DEFAULT_CLIENT_ENTRY_MODULE = "app/main.tsx";

/** The rung of `selectClientEntryV1` that decided: 1 is the first. */
export type ClientEntryRungV1 = 1 | 2 | 3 | 4 | 5 | 6;

/**
 * What the client entry resolves to. `entry`: one component. `ambiguous`: the deciding rung finds
 * several. `invalid-default`: a default export the deciding rung finds is not a component.
 * `none`: no rung finds a component.
 */
export type ClientEntrySelectionV1<N extends DeclNode = DeclNode> =
  | {
      readonly kind: "entry";
      readonly rung: ClientEntryRungV1;
      readonly candidate: ClientEntryCandidateV1<N>;
    }
  | {
      readonly kind: "ambiguous" | "invalid-default";
      readonly rung: ClientEntryRungV1;
      readonly candidates: readonly ClientEntryCandidateV1<N>[];
    }
  | { readonly kind: "none" };

/**
 * The one client-entry authority, default first. The first rung that finds a statement decides:
 * (1) a default export of the entry module, (2) an exported `App` component of the entry module,
 * (3) an exported component of the entry module, (4) a component of the entry module, (5) an
 * exported component, (6) a component. Only the entry module's default marks the entry;
 * a default elsewhere is an ordinary export. Lower rungs keep weak-model fallbacks.
 */
export function selectClientEntryV1<N extends DeclNode>(
  modules: Iterable<{ readonly path: string; readonly statements: readonly N[] }>,
  preferredModule: string = DEFAULT_CLIENT_ENTRY_MODULE,
): ClientEntrySelectionV1<N> {
  const statements: ClientEntryCandidateV1<N>[] = [];
  for (const module of modules)
    for (const declaration of module.statements)
      statements.push({ path: module.path, declaration });
  const components = statements.filter((item) => ComponentDecl.is(item.declaration));
  const preferred = (item: ClientEntryCandidateV1<N>) => item.path === preferredModule;
  const exported = (item: ClientEntryCandidateV1<N>) => item.declaration.exported === true;
  const rungs = [
    () => statements.filter((item) => preferred(item) && item.declaration.defaultExport === true),
    () =>
      components.filter(
        (item) =>
          preferred(item) &&
          exported(item) &&
          ComponentDecl.name(item.declaration as never) === "App",
      ),
    () => components.filter((item) => preferred(item) && exported(item)),
    () => components.filter(preferred),
    () => components.filter(exported),
    () => components,
  ];
  for (const [index, rung] of rungs.entries()) {
    const candidates = rung();
    if (candidates.length === 0) continue;
    const at = (index + 1) as ClientEntryRungV1;
    if (candidates.some((item) => !ComponentDecl.is(item.declaration)))
      return { kind: "invalid-default", rung: at, candidates };
    return candidates.length === 1
      ? { kind: "entry", rung: at, candidate: candidates[0]! }
      : { kind: "ambiguous", rung: at, candidates };
  }
  return { kind: "none" };
}
