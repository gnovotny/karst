import { describe, expect, test } from "vitest";

import {
  changeCursor,
  MAX_CHANGE_FACTS_PER_TRANSACTION,
  type ChangeCursor,
  type ChangeFactInput,
  type ChangeStreamReader,
} from "../change-stream";

export interface ChangeStreamContractFixture {
  readonly reader: ChangeStreamReader;
  readonly streamId: string;
  append(facts: readonly ChangeFactInput[]): Promise<ChangeCursor>;
  duplicate(cursor: ChangeCursor): Promise<void>;
  conflictingDuplicate(cursor: ChangeCursor): Promise<void>;
  corruptFact(cursor: ChangeCursor): Promise<void>;
  remove(cursor: ChangeCursor): Promise<void>;
  compactThrough(cursor: ChangeCursor): Promise<void>;
}

export interface ChangeStreamContractFactory {
  make(): Promise<ChangeStreamContractFixture>;
}

/** Shared observable contract for every durable-change reader adapter. */
export function runChangeStreamReaderContract(
  name: string,
  factory: ChangeStreamContractFactory,
): void {
  describe(`${name} — recoverable durable-change reader`, () => {
    test("selects a full snapshot before a reader has a cursor", async () => {
      const fixture = await factory.make();

      await expect(fixture.reader.read()).resolves.toMatchObject({
        type: "full-snapshot",
        reason: "initial",
        floor: { streamId: fixture.streamId, position: "0" },
      });
    });

    test("coalesces one transaction into a canonical bounded fact set", async () => {
      const fixture = await factory.make();
      await fixture.append([
        { kind: "row", table: "tasks" },
        { kind: "shape", scope: "project" },
        { kind: "row", table: "tasks" },
        { kind: "none" },
        { kind: "scope-unknown" },
        { kind: "scope-unknown" },
      ]);

      const read = await fixture.reader.read(changeCursor(fixture.streamId, "0"));
      expect(read).toEqual({
        type: "incremental",
        head: { streamId: fixture.streamId, position: "1" },
        floor: { streamId: fixture.streamId, position: "0" },
        groups: [
          {
            cursor: { streamId: fixture.streamId, position: "1" },
            facts: [
              { kind: "row", table: "tasks" },
              { kind: "shape", scope: "project" },
              { kind: "scope-unknown" },
            ],
          },
        ],
      });
      expect(Object.isFrozen(read)).toBe(true);
      if (read.type === "incremental") {
        expect(Object.isFrozen(read.groups)).toBe(true);
        expect(Object.isFrozen(read.groups[0])).toBe(true);
        expect(Object.isFrozen(read.groups[0]?.facts)).toBe(true);
        expect(read.groups.every((group) => Object.isFrozen(group.cursor))).toBe(true);
        expect(read.groups[0]?.facts.every(Object.isFrozen)).toBe(true);
      }
    });

    test("selects a full snapshot instead of admitting a malformed fact", async () => {
      const fixture = await factory.make();
      const cursor = await fixture.append([{ kind: "row", table: "tasks" }]);
      await fixture.corruptFact(cursor);

      const read = await fixture.reader.read(changeCursor(fixture.streamId, "0"));
      expect(read).toEqual({
        type: "full-snapshot",
        reason: "malformed",
        head: { streamId: fixture.streamId, position: "1" },
        floor: { streamId: fixture.streamId, position: "0" },
      });
      expect(Object.isFrozen(read)).toBe(true);
    });

    test("coalesces duplicate observation of the same cursor", async () => {
      const fixture = await factory.make();
      const cursor = await fixture.append([{ kind: "row", table: "tasks" }]);
      await fixture.duplicate(cursor);

      const read = await fixture.reader.read(changeCursor(fixture.streamId, "0"));
      expect(read).toMatchObject({ type: "incremental" });
      if (read.type === "incremental") {
        expect(read.groups).toHaveLength(1);
        expect(read.groups[0]?.cursor).toEqual(cursor);
      }
    });

    test("selects a full snapshot for conflicting facts at one cursor", async () => {
      const fixture = await factory.make();
      const cursor = await fixture.append([{ kind: "row", table: "tasks" }]);
      await fixture.conflictingDuplicate(cursor);

      await expect(fixture.reader.read(changeCursor(fixture.streamId, "0"))).resolves.toEqual({
        type: "full-snapshot",
        reason: "malformed",
        head: cursor,
        floor: { streamId: fixture.streamId, position: "0" },
      });
    });

    test("selects a full snapshot on stream-incarnation mismatch", async () => {
      const fixture = await factory.make();
      await fixture.append([{ kind: "row", table: "tasks" }]);

      await expect(fixture.reader.read(changeCursor("prior-stream", "1"))).resolves.toEqual({
        type: "full-snapshot",
        reason: "stream-mismatch",
        head: { streamId: fixture.streamId, position: "1" },
        floor: { streamId: fixture.streamId, position: "0" },
      });
    });

    test("selects a full snapshot when the cursor is below the retained floor", async () => {
      const fixture = await factory.make();
      const first = await fixture.append([{ kind: "row", table: "tasks" }]);
      await fixture.append([{ kind: "row", table: "projects" }]);
      await fixture.compactThrough(first);

      await expect(fixture.reader.read(changeCursor(fixture.streamId, "0"))).resolves.toEqual({
        type: "full-snapshot",
        reason: "below-floor",
        head: { streamId: fixture.streamId, position: "2" },
        floor: { streamId: fixture.streamId, position: "1" },
      });
    });

    test("selects a full snapshot when an un-compacted cursor interval is missing", async () => {
      const fixture = await factory.make();
      const first = await fixture.append([{ kind: "row", table: "tasks" }]);
      const missing = await fixture.append([{ kind: "row", table: "projects" }]);
      await fixture.append([{ kind: "row", table: "members" }]);
      await fixture.remove(missing);

      await expect(fixture.reader.read(first)).resolves.toEqual({
        type: "full-snapshot",
        reason: "gap",
        head: { streamId: fixture.streamId, position: "3" },
        floor: { streamId: fixture.streamId, position: "0" },
      });
    });

    test("does not allocate a cursor for a none-only writer classification", async () => {
      const fixture = await factory.make();
      const cursor = await fixture.append([{ kind: "none" }, { kind: "none" }]);

      expect(cursor).toEqual({ streamId: fixture.streamId, position: "0" });
      await expect(fixture.reader.read(cursor)).resolves.toEqual({
        type: "incremental",
        head: cursor,
        floor: cursor,
        groups: [],
      });
    });

    test("bounds the canonical persisted set after duplicate and none coalescing", async () => {
      const fixture = await factory.make();
      const cursor = await fixture.append(
        Array.from(
          { length: MAX_CHANGE_FACTS_PER_TRANSACTION + 1 },
          () =>
            [
              { kind: "row" as const, table: "tasks" },
              { kind: "none" as const },
              { kind: "scope-unknown" as const },
            ] as const,
        ).flat(),
      );

      await expect(fixture.reader.read(changeCursor(fixture.streamId, "0"))).resolves.toMatchObject(
        {
          type: "incremental",
          head: cursor,
          groups: [
            {
              cursor,
              facts: [{ kind: "row", table: "tasks" }, { kind: "scope-unknown" }],
            },
          ],
        },
      );
    });

    test("refuses malformed or oversized canonical fact sets without advancing the head", async () => {
      const fixture = await factory.make();

      await expect(fixture.append([{ kind: "row", table: "" }])).rejects.toBeInstanceOf(TypeError);
      await expect(
        fixture.append(
          Array.from({ length: MAX_CHANGE_FACTS_PER_TRANSACTION + 1 }, (_, index) => ({
            kind: "row" as const,
            table: `table-${index}`,
          })),
        ),
      ).rejects.toBeInstanceOf(RangeError);

      const origin = changeCursor(fixture.streamId, "0");
      await expect(fixture.reader.read(origin)).resolves.toEqual({
        type: "incremental",
        head: origin,
        floor: origin,
        groups: [],
      });
    });

    test("refuses non-string and overlong cursor fields at construction", () => {
      expect(() => changeCursor(7 as unknown as string, "0")).toThrowError(TypeError);
      expect(() => changeCursor(fixtureStreamName(), 7 as unknown as string)).toThrowError(
        TypeError,
      );
      expect(() => changeCursor(fixtureStreamName(), "1".repeat(1_000_000))).toThrowError(
        TypeError,
      );
    });

    test("selects a malformed full snapshot for forged cursors without invoking getters", async () => {
      const fixture = await factory.make();
      let getterCalls = 0;
      const getterCursor = Object.defineProperties(
        {},
        {
          streamId: {
            enumerable: true,
            get: () => {
              getterCalls += 1;
              throw new Error("cursor getter must not run");
            },
          },
          position: { enumerable: true, value: "0" },
        },
      );
      const origin = changeCursor(fixture.streamId, "0");
      const malformed = {
        type: "full-snapshot" as const,
        reason: "malformed" as const,
        head: origin,
        floor: origin,
      };

      for (const cursor of [
        7,
        { streamId: fixture.streamId, position: 0 },
        { streamId: fixture.streamId, position: "01" },
        {
          streamId: fixture.streamId,
          position: "1".repeat(1_000_000),
        },
        getterCursor,
      ]) {
        await expect(fixture.reader.read(cursor as ChangeCursor)).resolves.toEqual(malformed);
      }
      expect(getterCalls).toBe(0);
    });
  });
}

function fixtureStreamName(): string {
  return "contract-stream";
}
