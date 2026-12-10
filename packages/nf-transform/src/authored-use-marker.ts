import type { NormNode } from "@karst/nf-core";
import type { AuthoredUseRole, PrintedAuthoredUseMarker } from "@karst/atlas";

const AUTHENTICATED_MARKER_DECLARATIONS = new WeakMap<object, NormNode>();

export function issueAuthoredUseMarker(
  declaration: NormNode,
  marker: {
    readonly useSiteId: string;
    readonly nfOccurrencePath: readonly number[];
    readonly role: AuthoredUseRole;
  },
): PrintedAuthoredUseMarker {
  const issued = Object.freeze(marker) as PrintedAuthoredUseMarker;
  AUTHENTICATED_MARKER_DECLARATIONS.set(issued, declaration);
  return issued;
}

export function authoredUseMarkerDeclaration(value: object): NormNode | undefined {
  return AUTHENTICATED_MARKER_DECLARATIONS.get(value);
}

/** Raw issuance exists only behind the package's explicit testing entry. */
export function issueAuthoredUseMarkerForTesting(
  declaration: NormNode,
  marker: {
    readonly useSiteId: string;
    readonly nfOccurrencePath: readonly number[];
    readonly role: AuthoredUseRole;
  },
): PrintedAuthoredUseMarker {
  AUTHENTICATED_MARKER_DECLARATIONS.set(marker, declaration);
  return marker as PrintedAuthoredUseMarker;
}
