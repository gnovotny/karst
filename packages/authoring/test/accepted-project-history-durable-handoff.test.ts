import { describe, expect, it } from "vitest";

import { hashCanonicalId } from "@karst/crypto";
import { authoredSiteRoster } from "@karst/atlas";

import {
  admitDurableCanonicalObject,
  admitDurableCanonicalObjectForStaging,
  DurableObjectIntegrityError,
  encodeDurableProgramObject,
} from "../src/accepted-project-history/objects.js";
import {
  issuedSqliteAcceptedHistoryObjectPositions,
  sqliteAcceptedHistoryDurableObject,
} from "../src/accepted-project-history/sqlite-store.js";

/** A durable object whose id is the hash of its bytes. */
function pieceObject() {
  const bytes = new TextEncoder().encode("export const piece = 1;");
  return { family: "artifact-piece" as const, id: hashCanonicalId("b3:", bytes), bytes };
}

describe("accepted-history durable handoff", () => {
  it("reuses an unchanged admitted object and rejects mutation before SQLite staging", () => {
    const input = pieceObject();
    const admitted = admitDurableCanonicalObjectForStaging(input);

    expect(sqliteAcceptedHistoryDurableObject(admitted)).toEqual(
      sqliteAcceptedHistoryDurableObject(input),
    );

    const unowned = { ...input, bytes: Uint8Array.from(input.bytes) };
    unowned.bytes[0] ^= 1;
    expect(() => sqliteAcceptedHistoryDurableObject(unowned)).toThrow(DurableObjectIntegrityError);

    admitted.bytes[0] ^= 1;
    expect(() => sqliteAcceptedHistoryDurableObject(admitted)).toThrow(DurableObjectIntegrityError);
  });

  it("names only the durable carriers this process admitted as issued", () => {
    const carrier = sqliteAcceptedHistoryDurableObject(pieceObject());
    // A structurally equal copy, or one carrying other bytes, is verified by the store as before.
    const copy = { ...carrier };
    const forged = { ...carrier, bytes: Uint8Array.from(carrier.bytes).fill(0) };
    expect(issuedSqliteAcceptedHistoryObjectPositions([copy, carrier, forged])).toEqual([1]);
  });

  it("admits only unchanged bytes it encoded from a verified roster without decoding", () => {
    const roster = authoredSiteRoster({
      revision: 1,
      head: {
        sessionId: "session",
        walEpoch: "epoch",
        seq: 1,
        projectId: hashCanonicalId("npr2_b3:", new Uint8Array([1])) as never,
      },
      rows: [],
    });
    const object = encodeDurableProgramObject({ family: "authored-site-roster", value: roster });
    expect(object.id).toBe(roster.rosterId);
    expect(admitDurableCanonicalObjectForStaging(object)).toEqual(
      admitDurableCanonicalObject(object),
    );

    expect(() => admitDurableCanonicalObjectForStaging({ ...object, id: `${object.id}0` })).toThrow(
      DurableObjectIntegrityError,
    );

    const mutated = encodeDurableProgramObject({ family: "authored-site-roster", value: roster });
    mutated.bytes[mutated.bytes.byteLength - 1] ^= 1;
    expect(() => admitDurableCanonicalObjectForStaging(mutated)).toThrow();
  });
});
