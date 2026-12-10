import { createHash } from "node:crypto";
import {
  existsSync,
  fsyncSync,
  fstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { openHelmRunMarkers } from "../src/helm-run-marker.js";

it("keeps browser run markers confirmed across Edge directory fsync refusal", async () => {
  const directory = await mkdtemp(join(tmpdir(), "karst-browser-run-marker-"));
  let fileSyncs = 0;
  const edgeSync = (fd: number): void => {
    if (fstatSync(fd).isDirectory())
      throw Object.assign(new Error("Edge directory fsync"), { code: "EISDIR" });
    fileSyncs++;
    fsyncSync(fd);
  };
  try {
    const node = openHelmRunMarkers(directory, { fsync: edgeSync });
    expect(() => node.markActive("node-session")).toThrow(/Edge directory fsync/u);
    expect(() => node.markActive("next-session")).toThrow(/write is unconfirmed/u);
    expect(openHelmRunMarkers(directory).has("node-session")).toBe(true);

    const browser = openHelmRunMarkers(directory, { browserDirectory: true, fsync: edgeSync });
    browser.markActive("browser-session");
    expect(openHelmRunMarkers(directory).ids()).toEqual(["node-session", "browser-session"]);
    browser.markSettled("browser-session");
    expect(openHelmRunMarkers(directory).ids()).toEqual(["node-session"]);
    expect(fileSyncs).toBe(3);

    const otherError = openHelmRunMarkers(directory, {
      browserDirectory: true,
      fsync: (fd) => {
        if (fstatSync(fd).isDirectory())
          throw Object.assign(new Error("directory unavailable"), { code: "EIO" });
        fsyncSync(fd);
      },
    });
    expect(() => otherError.markActive("failed-session")).toThrow(/directory unavailable/u);
    expect(() => otherError.markActive("next-session")).toThrow(/write is unconfirmed/u);
    expect(openHelmRunMarkers(directory).has("failed-session")).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps each conversation's host-queued sends beside the markers: their count in the marker, their text in a queue file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "karst-browser-run-queued-"));
  const identity = (value: unknown) => value;
  const queueFile = (id: string) =>
    join(
      directory,
      "state",
      "browser-helm-queues",
      `${createHash("sha256").update(id).digest("hex")}.json`,
    );
  try {
    const markers = openHelmRunMarkers(directory);
    markers.markActive("chat-a");
    markers.setQueue("chat-a", [{ message: "one" }, { message: "two" }, { message: "three" }]);
    markers.setQueue("chat-b", [{ message: "only" }]);
    const reopened = openHelmRunMarkers(directory);
    expect([
      reopened.queued("chat-a"),
      reopened.queued("chat-b"),
      reopened.queued("other"),
    ]).toEqual([3, 1, 0]);
    expect(reopened.readQueue("chat-a", identity)).toEqual({
      kind: "entries",
      entries: [{ message: "one" }, { message: "two" }, { message: "three" }],
    });
    expect(reopened.readQueue("other", identity)).toEqual({ kind: "entries", entries: [] });
    expect(reopened.ids()).toEqual(["chat-a"]);
    const marker = readFileSync(join(directory, "state", "browser-helm-runs.json"), "utf8");
    expect(JSON.parse(marker)).toEqual({
      revision: 1,
      active: ["chat-a"],
      queued: { "chat-a": 3, "chat-b": 1 },
    });
    expect(marker).not.toContain("one");

    // Text that cannot be read, or that its decoder refuses, is reported lost with the recorded count.
    writeFileSync(queueFile("chat-b"), "{");
    expect(reopened.readQueue("chat-b", identity)).toEqual({ kind: "lost", count: 1 });
    expect(
      reopened.readQueue("chat-a", () => {
        throw new Error("refused");
      }),
    ).toEqual({ kind: "lost", count: 3 });
    rmSync(queueFile("chat-a"));
    expect(reopened.readQueue("chat-a", identity)).toEqual({ kind: "lost", count: 3 });

    // A failed text write leaves no stale text behind; the recorded count stays for the restart's notice.
    markers.setQueue("chat-c", [{ message: "kept" }]);
    const failing = openHelmRunMarkers(directory, {
      fsync: (fd) => {
        if (!fstatSync(fd).isDirectory()) throw new Error("queue sync failed");
        fsyncSync(fd);
      },
    });
    expect(() => failing.setQueue("chat-c", [{ message: "kept" }, { message: "new" }])).toThrow(
      /queue sync failed/u,
    );
    expect(existsSync(queueFile("chat-c"))).toBe(false);
    expect(openHelmRunMarkers(directory).readQueue("chat-c", identity)).toEqual({
      kind: "lost",
      count: 1,
    });

    const last = openHelmRunMarkers(directory);
    for (const id of ["chat-a", "chat-b", "chat-c"]) last.setQueue(id, []);
    last.markSettled("chat-a");
    expect(
      JSON.parse(readFileSync(join(directory, "state", "browser-helm-runs.json"), "utf8")),
    ).toEqual({ revision: 1, active: [] });
    expect(readdirSync(join(directory, "state", "browser-helm-queues"))).toEqual([]);
    expect(openHelmRunMarkers(directory).queued("chat-a")).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
