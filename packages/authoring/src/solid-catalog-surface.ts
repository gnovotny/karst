/**
 * Solid catalog membership over the accepted knowledge module. `open()` copies
 * disjoint component/utility Sets from `solidCatalogKnowledge.runtimeMembership`;
 * utilities never resolve as JSX catalog components. Exact named imports from
 * `karst/catalog` ride this surface.
 */
import { hashCanonicalId } from "@karst/crypto";
import { solidCatalogKnowledge } from "@karst/catalog/solid-knowledge";

export const SOLID_CATALOG_SPECIFIER = "karst/catalog";
const MEMBERSHIP_DOMAIN = "solid-catalog-membership-id-v1";
const ENC = new TextEncoder();

/**
 * Snapshot of candidate runtime membership. Constructed through
 * {@link SolidCatalogSurface.open}; resolution asks the copied Sets and
 * nothing else — no predicate callbacks, no query history.
 *
 * The specifier is pinned to {@link SOLID_CATALOG_SPECIFIER}. Component/utility
 * overlap refuses construction; silently choosing either class would make the
 * gate disagree with the canonical declaration.
 */
export class SolidCatalogSurface {
  private constructor(
    private readonly _knowledgeId: string,
    private readonly _membershipId: string,
    private readonly components: ReadonlySet<string>,
    private readonly utilities: ReadonlySet<string>,
  ) {}

  static open(): SolidCatalogSurface {
    const membership = solidCatalogKnowledge.runtimeMembership;
    if (
      membership === null ||
      typeof membership !== "object" ||
      !Array.isArray(membership.components) ||
      !Array.isArray(membership.utilities)
    ) {
      throw new TypeError("solid-catalog-surface: runtime membership is required");
    }
    const utilities = new Set<string>();
    for (const name of membership.utilities) {
      if (typeof name !== "string" || name.trim() === "") {
        throw new TypeError("solid-catalog-surface: utility membership must be a string array");
      }
      utilities.add(name);
    }
    const components = new Set<string>();
    for (const name of membership.components) {
      if (typeof name !== "string" || name.trim() === "") {
        throw new TypeError("solid-catalog-surface: component membership must be a string array");
      }
      if (utilities.has(name)) {
        throw new TypeError(
          `solid-catalog-surface: runtime export classified twice: ${JSON.stringify(name)}`,
        );
      }
      components.add(name);
    }
    const membershipId = hashCanonicalId(
      "b3:",
      ENC.encode(
        JSON.stringify({
          domain: MEMBERSHIP_DOMAIN,
          knowledgeId: solidCatalogKnowledge.knowledgeId,
          components: [...components].sort(),
          utilities: [...utilities].sort(),
        }),
      ),
    );
    return new SolidCatalogSurface(
      solidCatalogKnowledge.knowledgeId,
      membershipId,
      components,
      utilities,
    );
  }

  get knowledgeId(): string {
    return this._knowledgeId;
  }

  get membershipId(): string {
    return this._membershipId;
  }

  get packageSpecifier(): typeof SOLID_CATALOG_SPECIFIER {
    return SOLID_CATALOG_SPECIFIER;
  }

  get componentNames(): readonly string[] {
    return Object.freeze([...this.components].sort());
  }

  get utilityNames(): readonly string[] {
    return Object.freeze([...this.utilities].sort());
  }

  hasComponent(name: string): boolean {
    return this.components.has(name);
  }

  hasUtility(name: string): boolean {
    return this.utilities.has(name);
  }

  hasMember(name: string): boolean {
    return this.components.has(name) || this.utilities.has(name);
  }
}
