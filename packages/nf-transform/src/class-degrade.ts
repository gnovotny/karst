/**
 * @karst/nf-transform — the KST_CLASS_STRING_NOT_STATIC dynamic-class degrade, on the AUTHORED lane
 *
 *
 * WHY THIS EXISTS. KST_CLASS_STRING_NOT_STATIC `dynamic-class-degraded` was minted for exactly this
 * situation — a class string that is not statically knowable is *envelope-
 * degraded with a repair tag, never rejected* — and until it could not
 * fire on an authored module at all: `className={expr}` refused KST_INVALID_JSX_ATTRIBUTE_OR_CHILD at
 * normalization before any class-string parse ran, so the only emitter was the
 * compact-wire lane's `admitClassName`. The profile registry recorded that as
 * an observable obligation its row could not witness. Unjailing the attribute
 * without adding this would have been strictly worse than the jail: the module
 * would admit, contribute whatever class literals the derivation could harvest,
 * and say nothing at all about the part it could not see.
 *
 * THE TRIGGER IS TOTAL IN `collectClassDegrades`, and deliberately so. Every
 * `className` whose value is not a `StrLit` degrades — no attempt is made to
 * decide whether a particular expression happens to be exhaustively
 * harvestable. The alternative — a cleverness that stays quiet when it believes
 * it saw every branch — is a guard whose trigger is a heuristic, and the one
 * thing it would reliably do is stay quiet on the case it mis-analysed.
 *
 * THAT TOTALITY NO LONGER REACHES A CALLER ON THE SELECTED PATH. Under pinned
 * Tailwind `normalizeProject` (`styled-project.ts`) destructures the
 * result away as `_unpricedUnderPinnedTailwind` and returns a project carrying
 * no `classDegrades` at all; this function stays computed only for the legacy
 * `normalizeProjectModules` entry, the sole caller passing
 * `collectLegacyClassDegrades: true`. Read the paragraph above as the rule for
 * THIS function, never as the shipping behaviour of KST_CLASS_STRING_NOT_STATIC — a reader who took
 * it for the latter concluded the price was total when it is not.
 *
 * THE OTHER CONSUMER USES THE OPPOSITE POLICY. `degradeDynamicClass` is also
 * called by `class-candidate-harvest.ts`, which degrades only where its
 * symbolic evaluation ends `!complete`. So on the selected path `cn("p-4",
 * open() && "flex")` harvests `p-4` and `flex` and records NO degradation
 * (`class-candidate-harvest.test.ts`). The two policies answer different
 * questions — "there is a class value here I could not read" versus "here is a
 * site whose CSS I could not generate" — and only the second is priced today.
 *
 * This is a PRICE, not a refusal. It rides the admission result; nothing here
 * fails a module.
 */
import { forEachRuntimeChild, type NormNode } from "@karst/nf-core";
import { Attr, Call, Ident, PropRead } from "@karst/nf-core/nodes";

/** The surviving partial-credit diagnostic for a non-static authored class value. */
export interface StyleDiagnostic {
  readonly code: "KST_CLASS_STRING_NOT_STATIC";
  readonly diagnosticClass: "dynamic-class-degraded";
  readonly fault: "user";
  readonly repair: "lift-dynamic-class";
  readonly message: string;
  readonly input: string;
}

export function degradeDynamicClass(expr?: string): StyleDiagnostic {
  return {
    code: "KST_CLASS_STRING_NOT_STATIC",
    diagnosticClass: "dynamic-class-degraded",
    fault: "user",
    repair: "lift-dynamic-class",
    message:
      "template/computed class string is not statically knowable; hoist variants to explicit conditions",
    input: expr ?? "<dynamic>",
  };
}

/** One degraded authored class site: the file it sits in and its diagnostic. */
export interface ClassDegrade {
  readonly path: string;
  readonly diagnostic: StyleDiagnostic;
}

/**
 * A short, stable description of the offending value for the repair input.
 * Deliberately not a full print: this string lands in agent-facing repair
 * metadata, and `print.ts` is a much heavier dependency that can itself refuse.
 */
function describeValue(value: NormNode): string {
  // Split kind: CollectionDecl cannot reach here (module-level declaration only; this describes a class value).
  if (Call.is(value)) {
    const callee = Call.callee(value);
    if (Ident.is(callee)) return `${Ident.name(callee)}(…)`;
  }
  if (PropRead.is(value))
    return `props.${[PropRead.root(value), ...PropRead.path(value)].join(".")}`;
  if (Ident.is(value)) return Ident.name(value) ?? "<dynamic>";
  return `<${value.kind}>`;
}

/**
 * Collect one degrade per dynamic Solid `class` or legacy `className` in a
 * normalized file.
 *
 * Iterative walk rather than recursion: an authored module's NF depth is
 * author-controlled, and a stack overflow here would surface as an uncoded host
 * fault (KST_SOURCE_ADMISSION_CRASHED) on a path whose entire job is to attach a *code*.
 *
 * Runtime-analysis walker: class attributes are rendered values, never
 * type structure, so it stops at type edges.
 */
export function collectClassDegrades(path: string, nf: NormNode): ClassDegrade[] {
  const degrades: ClassDegrade[] = [];
  const pending: NormNode[] = [nf];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (Attr.is(node) && (Attr.name(node) === "class" || Attr.name(node) === "className")) {
      const value = Attr.value(node);
      if (value !== undefined && value.kind !== "StrLit") {
        degrades.push({ path, diagnostic: degradeDynamicClass(describeValue(value)) });
      }
    }
    forEachRuntimeChild(node, pushPending, pending);
  }
  return degrades;
}

function pushPending(child: NormNode, _index: number, pending: NormNode[]): void {
  pending.push(child);
}
