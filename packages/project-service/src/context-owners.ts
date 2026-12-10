import type { AcceptedProjectRevisionV3 } from "@karst/authoring/project-session";
import type { ProjectSessionAuthorities } from "./session-authorities.js";

/** An owner as far as the context owners read it: its authorities' links. */
export interface ContextOwnerV1 {
  readonly authorities: Pick<ProjectSessionAuthorities, "libraryLinkHash">;
}

/**
 * Owners by the derivation contexts they issued: what a revision was admitted under.
 * A context does not name the library partition, so owners of two partitions issue one context. A revision names its partition through its link.
 *
 * Each context keeps its issuers in issue order, not one per partition: a swap back to a partition
 * issues the context under a second owner of it, and a refused swap revokes that issue. With one
 * owner per partition the revocation would also forget the first owner, and the revisions it
 * admitted would resolve to no owner. Revoking restores the order before the issue.
 */
export class DerivationContextOwnersV1<O extends ContextOwnerV1> {
  /** Per context, its issuers, the latest issuer last. */
  private readonly byContext = new Map<string, O[]>();

  issued(contextId: string, owner: O): void {
    const owners = this.byContext.get(contextId);
    if (owners === undefined) {
      this.byContext.set(contextId, [owner]);
      return;
    }
    const index = owners.indexOf(owner);
    if (index >= 0) owners.splice(index, 1);
    owners.push(owner);
  }

  /** Forget `owner`'s issue of `contextId`; other owners' issues stay. */
  revoked(contextId: string, owner: O): void {
    const owners = this.byContext.get(contextId);
    const index = owners?.indexOf(owner) ?? -1;
    if (index < 0) return;
    owners!.splice(index, 1);
    if (owners!.length === 0) this.byContext.delete(contextId);
  }

  /**
   * The owner that admitted `revision`: of the owners that issued its context, the latest whose
   * link for its roster is its link. A revision without client libraries names no partition and
   * takes the latest issuer. Undefined when no owner of this process issued it.
   */
  async ownerOf(
    revision: Pick<AcceptedProjectRevisionV3, "derivationAuthority" | "ecosystem">,
  ): Promise<O | undefined> {
    const owners = this.byContext.get(revision.derivationAuthority.derivationContextId);
    if (owners === undefined) return undefined;
    const latestFirst = [...owners].reverse();
    const ecosystem = revision.ecosystem;
    if (ecosystem === undefined) return latestFirst[0];
    for (const owner of latestFirst) {
      if (
        (await owner.authorities.libraryLinkHash(ecosystem.sortedRequestedSpecifiers)) ===
        ecosystem.ecosystemModuleHash
      ) {
        return owner;
      }
    }
    return undefined;
  }
}
