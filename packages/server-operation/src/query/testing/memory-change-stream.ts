import {
  admitChangeCursor,
  canonicalChangeFacts,
  changeFactGroup,
  changeFloor,
  changeCursor,
  type ChangeFactGroup,
  type ChangeCursor,
  type ChangeFactInput,
  type ChangeFloor,
  type ChangeRead,
  type ChangeStreamReader,
  type FullSnapshotChangeRead,
} from "../change-stream";
import type { ChangeStreamContractFixture } from "./change-stream-contract-suite";

function sameFactSet(left: ChangeFactGroup, right: ChangeFactGroup): boolean {
  return (
    left.facts.length === right.facts.length &&
    left.facts.every((fact, index) => {
      const candidate = right.facts[index];
      if (candidate?.kind !== fact.kind) return false;
      if (fact.kind === "row") {
        return candidate.kind === "row" && candidate.table === fact.table;
      }
      if (fact.kind === "shape") {
        return candidate.kind === "shape" && candidate.scope === fact.scope;
      }
      return true;
    })
  );
}

function fullSnapshot(
  reason: FullSnapshotChangeRead["reason"],
  head: ChangeCursor,
  floor: ChangeFloor,
): FullSnapshotChangeRead {
  return Object.freeze({ type: "full-snapshot", reason, head, floor });
}

export class MemoryChangeStream implements ChangeStreamContractFixture {
  readonly streamId = "memory-stream-1";
  readonly reader: ChangeStreamReader = Object.freeze({
    read: (after?: ChangeCursor) => this.read(after),
  });
  private head = 0n;
  private floor = 0n;
  private readonly groups: ChangeFactGroup[] = [];
  private readonly corruptPositions = new Set<string>();

  async append(facts: readonly ChangeFactInput[]): Promise<ChangeCursor> {
    const canonical = canonicalChangeFacts(facts);
    if (canonical.length === 0) {
      return changeCursor(this.streamId, String(this.head));
    }
    const cursor = changeCursor(this.streamId, String(this.head + 1n));
    const group = changeFactGroup(cursor, canonical);
    this.head += 1n;
    this.groups.push(group);
    return cursor;
  }

  duplicate(cursor: ChangeCursor): Promise<void> {
    const group = this.groups.find((candidate) => candidate.cursor.position === cursor.position);
    if (group === undefined) throw new Error("unknown memory change cursor");
    this.groups.push(group);
    return Promise.resolve();
  }

  conflictingDuplicate(cursor: ChangeCursor): Promise<void> {
    this.groups.push(changeFactGroup(cursor, [{ kind: "row", table: "conflicting-table" }]));
    return Promise.resolve();
  }

  corruptFact(cursor: ChangeCursor): Promise<void> {
    this.corruptPositions.add(cursor.position);
    return Promise.resolve();
  }

  remove(cursor: ChangeCursor): Promise<void> {
    for (let index = this.groups.length - 1; index >= 0; index -= 1) {
      if (this.groups[index]!.cursor.position === cursor.position) {
        this.groups.splice(index, 1);
      }
    }
    return Promise.resolve();
  }

  compactThrough(cursor: ChangeCursor): Promise<void> {
    if (cursor.streamId !== this.streamId || BigInt(cursor.position) > this.head) {
      throw new Error("unknown memory change cursor");
    }
    this.floor = BigInt(cursor.position);
    for (let index = this.groups.length - 1; index >= 0; index -= 1) {
      if (BigInt(this.groups[index]!.cursor.position) <= this.floor) {
        this.groups.splice(index, 1);
      }
    }
    return Promise.resolve();
  }

  private read(after?: ChangeCursor): Promise<ChangeRead> {
    const head = changeCursor(this.streamId, String(this.head));
    const floor = changeFloor(this.streamId, String(this.floor));
    if (after !== undefined) {
      const admittedAfter = admitChangeCursor(after);
      if (admittedAfter === undefined) {
        return Promise.resolve(fullSnapshot("malformed", head, floor));
      }
      if (admittedAfter.streamId !== this.streamId) {
        return Promise.resolve(fullSnapshot("stream-mismatch", head, floor));
      }
      if (BigInt(admittedAfter.position) < this.floor) {
        return Promise.resolve(fullSnapshot("below-floor", head, floor));
      }
      if (
        this.groups.some(
          (group) =>
            BigInt(group.cursor.position) > BigInt(admittedAfter.position) &&
            this.corruptPositions.has(group.cursor.position),
        )
      ) {
        return Promise.resolve(fullSnapshot("malformed", head, floor));
      }
      const unseen = new Map<string, ChangeFactGroup>();
      for (const group of this.groups) {
        if (BigInt(group.cursor.position) <= BigInt(admittedAfter.position)) {
          continue;
        }
        const prior = unseen.get(group.cursor.position);
        if (prior !== undefined && !sameFactSet(prior, group)) {
          return Promise.resolve(fullSnapshot("malformed", head, floor));
        }
        unseen.set(group.cursor.position, group);
      }
      let expected = BigInt(admittedAfter.position) + 1n;
      for (const position of [...unseen.keys()].sort((left, right) =>
        BigInt(left) < BigInt(right) ? -1 : 1,
      )) {
        if (BigInt(position) !== expected) {
          return Promise.resolve(fullSnapshot("gap", head, floor));
        }
        expected += 1n;
      }
      if (expected !== this.head + 1n) {
        return Promise.resolve(fullSnapshot("gap", head, floor));
      }
      return Promise.resolve(
        Object.freeze({
          type: "incremental" as const,
          head,
          floor,
          groups: Object.freeze(
            [...unseen.values()].sort((left, right) =>
              BigInt(left.cursor.position) < BigInt(right.cursor.position) ? -1 : 1,
            ),
          ),
        }),
      );
    }
    return Promise.resolve(fullSnapshot("initial", head, floor));
  }
}
