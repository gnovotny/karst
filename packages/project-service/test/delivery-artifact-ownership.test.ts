import { describe, expect, test, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import * as hashing from "@karst/crypto";

import { ownDeliveryArtifactV2 } from "../src/project-authoring-host.js";
import { bindContentIdToBytes } from "@karst/atlas";

describe("delivery artifact ownership", () => {
  test("copies foreign bytes once, reuses its owner and validates every foreign owner", () => {
    const source = new TextEncoder().encode("unchanged runtime bytes");
    const id = hashCanonicalId("b3:", source);
    const digest = vi.spyOn(hashing, "hashCanonicalId");

    const owned = ownDeliveryArtifactV2({ id, bytes: source });
    expect(digest).toHaveBeenCalledTimes(1);
    source.fill(0);
    expect(new TextDecoder().decode(owned.bytes)).toBe("unchanged runtime bytes");

    expect(ownDeliveryArtifactV2(owned)).toBe(owned);
    expect(digest).toHaveBeenCalledTimes(1);

    expect(() =>
      ownDeliveryArtifactV2({
        id,
        bytes: new TextEncoder().encode("changed runtime bytes"),
      }),
    ).toThrow(/does not match its content identity/);
    expect(digest).toHaveBeenCalledTimes(2);

    const nextOwner = ownDeliveryArtifactV2({
      id,
      bytes: new TextEncoder().encode("unchanged runtime bytes"),
    });
    expect(nextOwner).not.toBe(owned);
    expect(digest).toHaveBeenCalledTimes(3);
    digest.mockRestore();
  });

  test("takes bytes this process encoded and hashed by reference, and hashes any other array", () => {
    const produced = new TextEncoder().encode("serving contract bytes");
    const id = hashCanonicalId("b3:", produced);
    bindContentIdToBytes(produced, id);
    const digest = vi.spyOn(hashing, "hashCanonicalId");

    const owned = ownDeliveryArtifactV2({ id, bytes: produced });
    expect(owned.bytes).toBe(produced);
    expect(digest).not.toHaveBeenCalled();

    // An equal copy is not the array the issuer hashed: it is copied and hashed.
    const copy = ownDeliveryArtifactV2({ id, bytes: Uint8Array.from(produced) });
    expect(copy.bytes).not.toBe(produced);
    expect(digest).toHaveBeenCalledTimes(1);
    digest.mockRestore();
  });
});
