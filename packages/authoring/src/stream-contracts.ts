/**
 * Structural catalog and stream option contracts retained for tool-surface composition.
 *
 * The statement executor and its operation channel were removed; these types
 * remain only as input vocabulary for hosts that still describe their catalog.
 */
import type { PropValue } from "@karst/nf-core";

export type Tier0StrictResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly unknownComponent: string }
  | {
      readonly ok: false;
      readonly issues: readonly { readonly path: string; readonly message: string }[];
    };

export interface LadderCatalog {
  has(component: string): boolean;
  tier0(component: string, props: Record<string, PropValue>): Tier0StrictResult;
  tier2Props(component: string, resolvedProps: Record<string, unknown>): Tier0StrictResult;
  events(component: string): readonly string[] | undefined;
  references(component: string): readonly string[] | undefined;
  childrenContract(component: string):
    | {
        readonly kind: "inline" | "nodes";
        readonly components?: readonly string[];
        readonly arity?: "exactly-one";
      }
    | undefined;
}
