// A conversation's versions are the tips of its Pi tree; a transcript user message finds its tree
// entry by its Pi message timestamp, on the current path only. A rewind or fork at a message can
// first restore the project to the revision recorded before it.
import { describe, expect, test, vi } from "vitest";
import { attachmentsBlock } from "@karst/chat/attachments-block";
import type { HelmTreeEntryV1, HelmTreeV1 } from "@karst/chat/protocol";
import type { HelmPart, HelmUserMessage } from "@karst/chat/state";
import {
  conversationVersions,
  droppedAttachments,
  restoreNotice,
  openConfirmation,
  restoreOffer,
  restoreThenMove,
  restoreThenMoveToasts,
  rewindRevision,
  userMessageEntries,
  type MoveResult,
} from "../src/panel/conversation-versions";
import type { HistoryCommandResult } from "../src/panel/history-channel";

function entry(
  id: string,
  parentId: string | null,
  role: "user" | "assistant" | "toolResult" | null,
  minute: number,
  preview?: string,
): HelmTreeEntryV1 {
  return {
    id,
    parentId,
    type: role === null ? "model_change" : "message",
    timestamp: `2026-11-23T10:${String(minute).padStart(2, "0")}:00.000Z`,
    ...(role === null ? {} : { role, messageTimestamp: 1_000 * minute }),
    ...(preview === undefined ? {} : { preview }),
  };
}

// u1 → a1 → u2 → a2 (first version), and u2' → a2' rewritten from a1 (second version).
const ENTRIES: readonly HelmTreeEntryV1[] = [
  entry("m0", null, null, 0),
  entry("u1", "m0", "user", 1, "build a todo app"),
  entry("a1", "u1", "assistant", 2, "Done."),
  entry("u2", "a1", "user", 3, "add due dates"),
  entry("t2", "u2", "toolResult", 4),
  entry("a2", "t2", "assistant", 5, "Added."),
  entry("u2b", "a1", "user", 6, "add priorities"),
  entry("a2b", "u2b", "assistant", 7, "Added priorities."),
];

describe("conversation versions", () => {
  test("one version per tip, the current first; headline is the latest user message on its path", () => {
    expect(conversationVersions({ leafId: "a2", entries: ENTRIES })).toEqual([
      {
        leafEntryId: "a2",
        headline: "add due dates",
        messageCount: 4,
        updatedAt: ENTRIES[5]!.timestamp,
        active: true,
      },
      {
        leafEntryId: "a2b",
        headline: "add priorities",
        messageCount: 4,
        updatedAt: ENTRIES[7]!.timestamp,
        active: false,
      },
    ]);
  });

  test("a rewound leaf with children is the current version; other tips follow newest first", () => {
    const versions = conversationVersions({ leafId: "a1", entries: ENTRIES });
    expect(versions.map((version) => [version.leafEntryId, version.active])).toEqual([
      ["a1", true],
      ["a2b", false],
      ["a2", false],
    ]);
    expect(versions[0]).toMatchObject({ headline: "build a todo app", messageCount: 2 });
  });

  test("a straight conversation has one version; an empty or absent tree has none", () => {
    const straight = ENTRIES.slice(0, 6);
    expect(conversationVersions({ leafId: "a2", entries: straight })).toHaveLength(1);
    expect(conversationVersions({ leafId: null, entries: [] })).toEqual([]);
    expect(conversationVersions(null)).toEqual([]);
  });
});

describe("user message entries", () => {
  test("maps each user message on the current path by its message timestamp", () => {
    const tree: HelmTreeV1 = { leafId: "a2b", entries: ENTRIES };
    expect([...userMessageEntries(tree)]).toEqual([
      [6_000, "u2b"],
      [1_000, "u1"],
    ]);
  });

  test("a timestamp two path messages share maps neither", () => {
    const tree: HelmTreeV1 = {
      leafId: "u2",
      entries: [
        { ...entry("u1", null, "user", 1), messageTimestamp: 5 },
        { ...entry("a1", "u1", "assistant", 2) },
        { ...entry("u2", "a1", "user", 3), messageTimestamp: 5 },
      ],
    };
    expect(userMessageEntries(tree).size).toBe(0);
  });

  test("no leaf, no entries", () => {
    expect(userMessageEntries({ leafId: null, entries: ENTRIES }).size).toBe(0);
    expect(userMessageEntries(null).size).toBe(0);
  });
});

describe("the restore notice", () => {
  const message = (text: string, images: number): HelmUserMessage => ({
    role: "user",
    key: "u",
    timestamp: 1,
    parts: [
      { kind: "text", key: "u:0", text, final: true },
      ...Array.from({ length: images }, (_, index): HelmPart => ({
        kind: "image",
        key: `u:${index + 1}`,
        mimeType: "image/png",
      })),
    ],
  });
  const block = attachmentsBlock({
    images: [
      { id: "i1", mimeType: "image/png" },
      { id: "i2", mimeType: "image/jpeg" },
    ],
    files: [{ id: "f1", name: "notes.md", bytes: 12 }],
  });

  test("a rewind or fork of a message with attachments says how many stay behind", () => {
    expect(droppedAttachments(message(`fix this\n\n${block}`, 2))).toBe(3);
    expect(restoreNotice(3)).toBe("3 attachments were not restored: attach them again.");
    expect(restoreNotice(1)).toBe("1 attachment was not restored: attach it again.");
  });

  test("an image Pi dropped still counts, as the block lists it; a plain message has none", () => {
    expect(droppedAttachments(message(`fix this\n\n${block}`, 1))).toBe(3);
    expect(droppedAttachments(message("fix this", 0))).toBe(0);
    expect(restoreNotice(0)).toBeNull();
  });
});

/** A `karst-revision` record: the latest accepted revision when the next user message was sent. */
const record = (id: string, parentId: string | null, revision: string): HelmTreeEntryV1 => ({
  id,
  parentId,
  type: "custom",
  timestamp: "2026-11-30T10:00:00.000Z",
  acceptedRevisionId: revision,
});

describe("the revision a rewind restores", () => {
  // r1 → u1 → a1 → r2 → p2 (another custom entry) → u2 → a2, and r3 → u3 on a branch from a1.
  const tree: HelmTreeV1 = {
    leafId: "a2",
    entries: [
      record("r1", null, "rev-40"),
      entry("u1", "r1", "user", 1),
      entry("a1", "u1", "assistant", 2),
      record("r2", "a1", "rev-42"),
      { ...record("p2", "r2", "x"), acceptedRevisionId: undefined },
      entry("u2", "p2", "user", 3),
      entry("a2", "u2", "assistant", 4),
      record("r3", "a1", "rev-50"),
      entry("u3", "r3", "user", 5),
    ],
  };

  test("is the record written before the message, past other entries", () => {
    expect(rewindRevision(tree, "u2")).toBe("rev-42");
    expect(rewindRevision(tree, "u1")).toBe("rev-40");
  });

  test("is none when only an earlier message's record exists", () => {
    const unrecorded: HelmTreeV1 = {
      leafId: "u2",
      entries: [
        record("r1", null, "rev-40"),
        entry("u1", "r1", "user", 1),
        entry("a1", "u1", "assistant", 2),
        entry("u2", "a1", "user", 3),
      ],
    };
    expect(rewindRevision(unrecorded, "u2")).toBeNull();
  });

  test("is none for every message sharing one record; a fresher record of its own counts", () => {
    // A rewind left the leaf on U1's record, and U3's own record write failed.
    const shared: HelmTreeV1 = {
      leafId: "u3",
      entries: [
        record("r40", null, "rev-40"),
        entry("u1", "r40", "user", 1),
        entry("u3", "r40", "user", 3),
      ],
    };
    expect(rewindRevision(shared, "u1")).toBeNull();
    expect(rewindRevision(shared, "u3")).toBeNull();
    // U3's own record was written: each message keeps its own.
    const resent: HelmTreeV1 = {
      leafId: "u3",
      entries: [
        record("r40", null, "rev-40"),
        entry("u1", "r40", "user", 1),
        record("r45", "r40", "rev-45"),
        entry("u3", "r45", "user", 3),
      ],
    };
    expect(rewindRevision(resent, "u1")).toBe("rev-40");
    expect(rewindRevision(resent, "u3")).toBe("rev-45");
  });

  test("ignores a record on another branch", () => {
    expect(rewindRevision(tree, "u3")).toBe("rev-50");
    expect(
      rewindRevision({ ...tree, entries: tree.entries.filter((e) => e.id !== "r2") }, "u2"),
    ).toBeNull();
    expect(rewindRevision(null, "u2")).toBeNull();
    expect(rewindRevision(tree, "missing")).toBeNull();
  });
});

describe("the restore a rewind offers", () => {
  const listed = (sequence: number, revision: string) => ({
    sequence,
    annotation: {
      accepted: { acceptedRevisionId: revision, acceptedRecordId: `record-${revision}` },
    },
  });
  // Newest first, as `read_history` lists revisions.
  const history = [listed(45, "rev-45"), listed(44, "rev-44"), listed(40, "rev-40")] as never;

  test("restores the record's revision, planned against the newest, reverting the ones after", () => {
    expect(restoreOffer(history, "rev-40")).toEqual({
      target: { acceptedRevisionId: "rev-40", acceptedRecordId: "record-rev-40" },
      latest: { acceptedRevisionId: "rev-45", acceptedRecordId: "record-rev-45" },
      reverted: 5,
    });
  });

  test("offers nothing for the newest revision or one history does not list", () => {
    expect(restoreOffer(history, "rev-45")).toBeNull();
    expect(restoreOffer(history, "rev-39")).toBeNull();
    expect(restoreOffer([], "rev-40")).toBeNull();
  });
});

describe("opening a rewind or fork", () => {
  const open = (changes: Partial<Parameters<typeof openConfirmation>[0]>) =>
    openConfirmation({
      restoreProject: true,
      record: "rev-40",
      latest: "rev-45",
      skip: false,
      ...changes,
    });

  test("a project chat offers the message's record unless it is the latest", () => {
    expect(open({})).toEqual({ confirm: true, offer: "rev-40" });
    expect(open({ latest: "rev-40" })).toEqual({ confirm: true, offer: null });
    // Before history status arrives, the read decides.
    expect(open({ latest: undefined }).offer).toBe("rev-40");
    expect(open({ record: null }).offer).toBeNull();
  });

  test("a program chat offers no restore", () => {
    expect(open({ restoreProject: false })).toEqual({ confirm: true, offer: null });
  });

  test("a skipped confirmation shows only while it offers a restore", () => {
    expect(open({ skip: true })).toEqual({ confirm: true, offer: "rev-40" });
    expect(open({ skip: true, latest: "rev-40" }).confirm).toBe(false);
    expect(open({ skip: true, restoreProject: false }).confirm).toBe(false);
  });
});

describe("restore, then rewind or fork", () => {
  const DELIVERY = {
    sourceSynchronization: { kind: "synchronized" },
    application: { kind: "active" },
    servedPromotion: { kind: "served" },
  } as const;
  const SELECTOR = { acceptedRevisionId: "apr2_b3:40", acceptedRecordId: "aprr3_b3:40" } as const;
  const settled = (outcome: "accepted" | "unchanged"): HistoryCommandResult => ({
    kind: "served",
    value: { kind: "restore", outcome, target: SELECTOR, accepted: SELECTOR, delivery: DELIVERY },
  });
  const REFUSED: HistoryCommandResult = {
    kind: "refused",
    diagnostics: [
      {
        code: "KST_HISTORY_STATE_CONFLICT",
        message: "The draft is dirty.",
        fault: "user",
        repair: { id: "none", params: {} },
      },
    ],
  };
  const moveRefused = (kind: "transport" | "pi") =>
    ({
      ok: false,
      failure:
        kind === "transport"
          ? { kind, requestId: null, command: "navigate_tree", message: "Timed out." }
          : { kind, requestId: "r1", command: "navigate_tree", error: "Busy." },
    }) as MoveResult;

  test("restores before it rewinds, and rewinds after an accepted or unchanged restore", async () => {
    for (const kind of ["accepted", "unchanged"] as const) {
      const order: string[] = [];
      const result = await restoreThenMove(
        async () => {
          order.push("restore");
          return settled(kind);
        },
        async () => {
          order.push("rewind");
          return { ok: true };
        },
      );
      expect(order).toEqual(["restore", "rewind"]);
      expect(result.move).toEqual({ ok: true });
      expect(restoreThenMoveToasts(result, "Couldn't rewind", "rewind")).toEqual([]);
    }
  });

  test("a refused or cancelled restore sends nothing else; the refusal is one error toast", async () => {
    const move = vi.fn(async () => ({ ok: true }) as const);
    const refused = await restoreThenMove(async () => REFUSED, move);
    const cancelled = await restoreThenMove(async () => null, move);
    expect(move).not.toHaveBeenCalled();
    expect(refused.move).toBeNull();
    const toasts = restoreThenMoveToasts(refused, "Couldn't rewind", "rewind");
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      variant: "error",
      description: expect.stringContaining("KST_HISTORY_STATE_CONFLICT"),
    });
    expect(restoreThenMoveToasts(cancelled, "Couldn't rewind", "rewind")).toEqual([]);
  });

  test("an accepted restore then a refused rewind names both; a lost answer leaves the rewind unknown", async () => {
    const refused = await restoreThenMove(
      async () => settled("accepted"),
      async () => moveRefused("pi"),
    );
    const [both] = restoreThenMoveToasts(refused, "Couldn't rewind", "rewind");
    expect(restoreThenMoveToasts(refused, "Couldn't rewind", "rewind")).toHaveLength(1);
    expect(both).toMatchObject({ variant: "error", description: "Busy." });
    expect(both!.title).toMatch(/restored.*rewound/i);
    const lost = await restoreThenMove(
      async () => settled("accepted"),
      async () => moveRefused("transport"),
    );
    const [unknown] = restoreThenMoveToasts(lost, "Couldn't fork this chat", "fork");
    expect(unknown!.title).toMatch(/restored.*fork.*unknown/i);
  });

  test("without a restore, or after an unchanged one, a refused rewind keeps its own title", async () => {
    for (const restore of [null, async () => settled("unchanged")]) {
      const result = await restoreThenMove(restore, async () => moveRefused("pi"));
      expect(restoreThenMoveToasts(result, "Couldn't rewind", "rewind")).toEqual([
        { variant: "error", title: "Couldn't rewind", description: "Busy." },
      ]);
    }
  });
});
