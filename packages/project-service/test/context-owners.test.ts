import { describe, expect, it } from "vitest";
import { DerivationContextOwnersV1, type ContextOwnerV1 } from "../src/context-owners.js";

type Revision = Parameters<DerivationContextOwnersV1<ContextOwnerV1>["ownerOf"]>[0];

/** An owner whose link for any roster is `link`; owners of one partition share their links. */
const owner = (link: `b3:${string}`): ContextOwnerV1 => ({
  authorities: { libraryLinkHash: async () => link },
});

const revision = (contextId: string, link?: `b3:${string}`): Revision =>
  ({
    derivationAuthority: { derivationContextId: contextId },
    ...(link === undefined
      ? {}
      : { ecosystem: { ecosystemModuleHash: link, sortedRequestedSpecifiers: ["karst/helm"] } }),
  }) as Revision;

describe("derivation context owners", () => {
  // A swap issues the serving context again under another partition.
  it("finds the owner of a revision's own partition when two partitions share its context", async () => {
    const owners = new DerivationContextOwnersV1<ContextOwnerV1>();
    const before = owner("b3:l1");
    const after = owner("b3:l2");
    owners.issued("c", before);
    owners.issued("c", after);

    expect(await owners.ownerOf(revision("c", "b3:l1"))).toBe(before);
    expect(await owners.ownerOf(revision("c", "b3:l2"))).toBe(after);
    // A link no owner of this process produced, or a context none issued.
    expect(await owners.ownerOf(revision("c", "b3:l3"))).toBeUndefined();
    expect(await owners.ownerOf(revision("other", "b3:l1"))).toBeUndefined();
    // Without client libraries a revision names no partition: the latest issuer.
    expect(await owners.ownerOf(revision("c"))).toBe(after);
    owners.issued("c", before);
    expect(await owners.ownerOf(revision("c"))).toBe(before);
  });

  it("revokes only the reverted owner's issue", async () => {
    const owners = new DerivationContextOwnersV1<ContextOwnerV1>();
    const serving = owner("b3:l1");
    const candidate = owner("b3:l2");
    owners.issued("c", serving);
    owners.issued("c", candidate);
    owners.revoked("c", candidate);

    expect(await owners.ownerOf(revision("c", "b3:l2"))).toBeUndefined();
    expect(await owners.ownerOf(revision("c", "b3:l1"))).toBe(serving);
    expect(await owners.ownerOf(revision("c"))).toBe(serving);
    // Another owner of the same partition does not revoke the issuer's entry.
    owners.revoked("c", owner("b3:l1"));
    expect(await owners.ownerOf(revision("c", "b3:l1"))).toBe(serving);
  });

  // A0 serves, a swap to B is accepted, a swap back to A (A1) is refused.
  it("restores the earlier owner of a partition when a later owner's issue is revoked", async () => {
    const owners = new DerivationContextOwnersV1<ContextOwnerV1>();
    const a0 = owner("b3:la");
    const b = owner("b3:lb");
    const a1 = owner("b3:la");
    owners.issued("c", a0);
    owners.issued("c", b);
    owners.issued("c", a1);
    expect(await owners.ownerOf(revision("c", "b3:la"))).toBe(a1);
    owners.revoked("c", a1);

    expect(await owners.ownerOf(revision("c", "b3:la"))).toBe(a0);
    expect(await owners.ownerOf(revision("c", "b3:lb"))).toBe(b);
    expect(await owners.ownerOf(revision("c"))).toBe(b);
  });
});
