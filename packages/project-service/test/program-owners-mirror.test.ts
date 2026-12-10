/** Serving's mirror of authoring's program owner index, fed by `program-owners` events. */
import { describe, expect, it } from "vitest";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { createProgramIds, type ProgramOwnersChangeV1 } from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import { createProgramOwnersMirror } from "../src/program-owners-mirror.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";

const id = (value: string) => value as ProgramId;

/** An index over stub stores, forwarded to a mirror as the runtime forwards it. */
function world(pointers: readonly { programId: string; ownerUserId?: string }[]) {
  const lifetimes = createProgramLifetimes({
    durable: { open: async () => null },
    marked: (programId) => ids.ephemeral(programId),
  });
  const ids = createProgramIds({
    lifetimes,
    durable: {
      open: async () => null,
      list: async () => pointers as never,
      detachName: async () => undefined,
    },
    generation: {
      open: async () => undefined,
      mark: async () => {
        throw new Error("not asked");
      },
    },
  });
  const events = createAuthoringEvents(() => undefined);
  const mirror = createProgramOwnersMirror(events);
  const posted: ProgramOwnersChangeV1[] = [];
  const post = (change: ProgramOwnersChangeV1) => {
    posted.push(change);
    events.post({ kind: "program-owners", change });
  };
  return {
    ids,
    mirror,
    posted,
    /** The runtime's join: forward every change, then say the index exists. */
    join() {
      ids.subscribeOwners(post);
      post({ known: ids.ownersKnown(), owners: [] });
    },
  };
}

describe("the program owners mirror", () => {
  it("reads as the index after every change, and posts a startup rebuild as one change", async () => {
    const { ids, mirror, posted, join } = world([
      { programId: "pointer-only" },
      { programId: "bea-pointer", ownerUserId: "bea" },
    ]);
    const probe = ["ada-marked", "bea-pointer", "pointer-only", "cid-live", "unknown"];
    const same = () =>
      expect([probe.map((p) => mirror.ownerOf(p)), mirror.ownersKnown()]).toEqual([
        probe.map((p) => ids.ownerOf(id(p))),
        ids.ownersKnown(),
      ]);
    expect(mirror.indexed()).toBe(false);
    join();
    expect(mirror.indexed()).toBe(true);
    same();
    ids.recover([
      {
        kind: "record",
        record: {
          programId: id("ada-marked"),
          marker: { persistence: "ephemeral", invocation: "i-1", ownerUserId: "ada" },
        },
      },
      {
        kind: "record",
        record: {
          programId: id("project-marked"),
          marker: { persistence: "ephemeral", invocation: "i-2" },
        },
      },
    ] as never);
    same();
    // Recovery alone does not make owners known.
    expect(mirror.ownersKnown()).toBe(false);
    await ids.recoverNames();
    same();
    expect(mirror.ownersKnown()).toBe(true);
    expect(mirror.ownerOf("bea-pointer")).toBe("bea");
    // A live mark posts its owner on its own.
    ids.marked(id("cid-live"), { persistence: "durable", invocation: null, ownerUserId: "cid" });
    same();
    expect(mirror.ownerOf("cid-live")).toBe("cid");
    expect(posted).toEqual([
      { known: false, owners: [] },
      { known: false, owners: [["ada-marked", "ada"]] },
      { known: true, owners: [["bea-pointer", "bea"]] },
      { known: true, owners: [["cid-live", "cid"]] },
    ]);
    // Every change is data a message port carries.
    expect(posted.map((change) => structuredClone(change))).toEqual(posted);
  });

  it("holds an owner indexed before owners are known for the rebuild's change, and posts none twice", async () => {
    const { ids, posted, join } = world([]);
    join();
    const marker = { persistence: "durable" as const, invocation: null, ownerUserId: "ada" };
    ids.marked(id("ada-notes"), marker);
    expect(posted).toHaveLength(1);
    ids.recover([]);
    await ids.recoverNames();
    ids.marked(id("ada-notes"), marker);
    expect(posted).toEqual([
      { known: false, owners: [] },
      { known: false, owners: [["ada-notes", "ada"]] },
      { known: true, owners: [] },
    ]);
  });

  it("stops applying changes once stopped", async () => {
    const { ids, mirror, join } = world([]);
    join();
    ids.recover([]);
    await ids.recoverNames();
    mirror.stop();
    ids.marked(id("ada-notes"), { persistence: "durable", invocation: null, ownerUserId: "ada" });
    expect(mirror.ownerOf("ada-notes")).toBeNull();
  });
});
