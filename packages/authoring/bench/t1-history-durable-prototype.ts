/**
 * THROWAWAY PROTOTYPE: compares durable accepted-history recovery layouts.
 * It is measurement code, not a production codec or proposed public interface.
 */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { hashCanonicalId } from "@karst/crypto";

type Layout = "current-scan" | "flat-checkpoint" | "rooted-index";
export type Work = {
  reads: number;
  bytesRead: number;
  writes: number;
  bytesWritten: number;
  fsyncs: number;
  hashes: number;
  decodes: number;
  directoryEntries: number;
  encodedBytes: number;
};
type RecordV1 = {
  seq: number;
  selector: string;
  sourceRoot: string;
  token: string | null;
  nonce: string | null;
};
type Roots = { head: string; selectors: string; spent: string; project: string };

const encoder = new TextEncoder();
export const emptyWork = (): Work => ({
  reads: 0,
  bytesRead: 0,
  writes: 0,
  bytesWritten: 0,
  fsyncs: 0,
  hashes: 0,
  decodes: 0,
  directoryEntries: 0,
  encodedBytes: 0,
});
let activeWork: Work | null = null;
const encode = (value: unknown): Uint8Array => {
  const bytes = encoder.encode(JSON.stringify(value));
  if (activeWork !== null) activeWork.encodedBytes += bytes.byteLength;
  return bytes;
};
const decode = <T>(bytes: Uint8Array, work: Work): T => {
  work.decodes += 1;
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
};
const digest = (domain: string, bytes: Uint8Array, work: Work): string => {
  work.hashes += 1;
  return hashCanonicalId("b3:", new Uint8Array([...encoder.encode(domain), 0, ...bytes]));
};
const ensure = (path: string): void => {
  mkdirSync(path, { recursive: true });
};
const syncDirectory = (path: string, work: Work): void => {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
    work.fsyncs += 1;
  } finally {
    closeSync(fd);
  }
};
const durableWrite = (path: string, bytes: Uint8Array, work: Work): void => {
  ensure(dirname(path));
  const temporary = `${path}.prototype-tmp`;
  const fd = openSync(temporary, "w", 0o600);
  try {
    writeFileSync(fd, bytes);
    work.writes += 1;
    work.bytesWritten += bytes.byteLength;
    fsyncSync(fd);
    work.fsyncs += 1;
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
  syncDirectory(dirname(path), work);
};
const read = (path: string, work: Work): Uint8Array => {
  const bytes = readFileSync(path);
  work.reads += 1;
  work.bytesRead += bytes.byteLength;
  return bytes;
};
const list = (path: string, work: Work): string[] => {
  const names = readdirSync(path).sort();
  work.directoryEntries += names.length;
  return names;
};
const fileSize = (root: string): number => {
  let total = 0;
  const visit = (path: string): void => {
    for (const name of readdirSync(path)) {
      const child = join(path, name);
      const stat = statSync(child);
      if (stat.isDirectory()) visit(child);
      else total += stat.size;
    }
  };
  visit(root);
  return total;
};
export const measured = <T>(operation: string, fn: (work: Work) => T) => {
  const work = emptyWork();
  const before = process.memoryUsage().rss;
  const ioBefore = processIo();
  const start = process.hrtime.bigint();
  activeWork = work;
  let value: T;
  try {
    value = fn(work);
  } finally {
    activeWork = null;
  }
  const ioAfter = processIo();
  return {
    operation,
    elapsedNs: Number(process.hrtime.bigint() - start),
    rssDeltaBytes: process.memoryUsage().rss - before,
    work,
    processIoDelta: Object.fromEntries(
      Object.keys(ioAfter).map((key) => [key, ioAfter[key]! - ioBefore[key]!]),
    ),
    value,
  };
};

const processIo = (): Record<string, number> =>
  Object.fromEntries(
    readFileSync("/proc/self/io", "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const [key, value] = line.split(": ");
        return [key!, Number(value)];
      }),
  );

export const record = (seq: number, replayPopulation: number, liveP: number): RecordV1 => ({
  seq,
  selector: `revision-${seq.toString().padStart(8, "0")}`,
  sourceRoot: `project-${liveP}-stable`,
  token: seq < replayPopulation ? `token-${seq.toString().padStart(8, "0")}` : null,
  nonce: seq < replayPopulation ? `nonce-${seq.toString().padStart(8, "0")}` : null,
});

class CurrentScan {
  constructor(readonly root: string) {
    ensure(join(root, "segments"));
    ensure(join(root, "tail"));
  }
  initialize(H: number, replay: number, liveP: number, work: Work): void {
    const rows = Array.from({ length: H }, (_, seq) => record(seq, replay, liveP));
    durableWrite(join(this.root, "segments", "00000000.wal"), encode(rows), work);
    durableWrite(join(this.root, "CURRENT"), encode({ segment: 0, head: H - 1 }), work);
  }
  append(row: RecordV1, work: Work): void {
    const path = join(this.root, "tail", "current.wal");
    const rows = existsSync(path) ? decode<RecordV1[]>(read(path, work), work) : [];
    rows.push(row);
    durableWrite(path, encode(rows), work);
  }
  recover(work: Work): RecordV1 {
    decode(read(join(this.root, "CURRENT"), work), work);
    const rows: RecordV1[] = [];
    for (const name of list(join(this.root, "segments"), work))
      rows.push(...decode<RecordV1[]>(read(join(this.root, "segments", name), work), work));
    const tail = join(this.root, "tail", "current.wal");
    if (existsSync(tail)) rows.push(...decode<RecordV1[]>(read(tail, work), work));
    const spent = new Set<string>();
    for (const row of rows) if (row.token !== null) spent.add(`${row.token}\0${row.nonce}`);
    return rows.at(-1)!;
  }
  lookup(selector: string, work: Work): RecordV1 | null {
    this.recover(work);
    for (const name of list(join(this.root, "segments"), work)) {
      const found = decode<RecordV1[]>(read(join(this.root, "segments", name), work), work).find(
        (row) => row.selector === selector,
      );
      if (found) return found;
    }
    return null;
  }
  checkpoint(work: Work): void {
    const rows: RecordV1[] = [];
    for (const name of list(join(this.root, "segments"), work))
      rows.push(...decode<RecordV1[]>(read(join(this.root, "segments", name), work), work));
    const tail = join(this.root, "tail", "current.wal");
    if (existsSync(tail)) rows.push(...decode<RecordV1[]>(read(tail, work), work));
    durableWrite(join(this.root, "segments", "00000001.wal"), encode(rows), work);
    durableWrite(join(this.root, "CURRENT"), encode({ segment: 1, head: rows.at(-1)!.seq }), work);
  }
}

type TrieNode = {
  value: { key: string; payload: string } | null;
  children: Record<string, string>;
};
class ObjectTrie {
  constructor(private root: string) {
    ensure(join(root, "objects"));
  }
  private path(id: string): string {
    const hex = id.slice(3);
    return join(this.root, "objects", hex.slice(0, 2), hex);
  }
  private load(id: string | null, work: Work): TrieNode {
    if (id === null) return { value: null, children: {} };
    const bytes = read(this.path(id), work);
    if (digest("t1-history-trie-v1", bytes, work) !== id)
      throw new Error("trie object hash mismatch");
    return decode<TrieNode>(bytes, work);
  }
  private store(node: TrieNode, work: Work): string {
    const canonical = encode({
      value: node.value,
      children: Object.fromEntries(Object.entries(node.children).sort()),
    });
    const id = digest("t1-history-trie-v1", canonical, work);
    const path = this.path(id);
    if (!existsSync(path)) durableWrite(path, canonical, work);
    return id;
  }
  key(value: string, work: Work): string {
    return digest("t1-history-key-v1", encoder.encode(value), work).slice(3, 11);
  }
  set(root: string | null, keyText: string, value: string, work: Work): string {
    const key = this.key(keyText, work);
    const visit = (id: string | null, depth: number): string => {
      const node = this.load(id, work);
      if (depth === key.length)
        return this.store(
          { value: { key: keyText, payload: value }, children: node.children },
          work,
        );
      const nibble = key[depth]!;
      const child = visit(node.children[nibble] ?? null, depth + 1);
      return this.store(
        { value: node.value, children: { ...node.children, [nibble]: child } },
        work,
      );
    };
    return visit(root, 0);
  }
  get(root: string, keyText: string, work: Work): string | null {
    const key = this.key(keyText, work);
    let id: string | null = root;
    for (let depth = 0; depth <= key.length; depth += 1) {
      const node = this.load(id, work);
      if (depth === key.length) return node.value?.key === keyText ? node.value.payload : null;
      id = node.children[key[depth]!] ?? null;
      if (id === null) return null;
    }
    return null;
  }
}

export class Candidate {
  readonly trie: ObjectTrie;
  constructor(
    readonly root: string,
    readonly layout: Exclude<Layout, "current-scan">,
  ) {
    ensure(root);
    ensure(join(root, "tail", "0"));
    this.trie = new ObjectTrie(root);
  }
  initialize(H: number, replay: number, liveP: number, work: Work): void {
    let roots: Roots = { head: "", selectors: "", spent: "", project: "" };
    if (this.layout === "flat-checkpoint") {
      const selectors: Record<string, number> = {};
      const spent: Record<string, true> = {};
      const project: Record<string, string> = {};
      for (let seq = 0; seq < H; seq += 1) {
        const row = record(seq, replay, liveP);
        selectors[row.selector] = seq;
        if (row.token) spent[`${row.token}\0${row.nonce}`] = true;
      }
      for (let i = 0; i < liveP; i += 1) project[`src/${i}.ts`] = `content-${i}`;
      for (const [name, value] of Object.entries({ selectors, spent, project })) {
        const bytes = encode(value);
        const id = digest(`t1-${name}-flat-v1`, bytes, work);
        durableWrite(join(this.root, `${name}-${id.slice(3)}.bin`), bytes, work);
        roots = { ...roots, [name]: id };
      }
    } else {
      let selectors: string | null = null,
        spent: string | null = null,
        project: string | null = null;
      for (let seq = 0; seq < H; seq += 1) {
        const row = record(seq, replay, liveP);
        selectors = this.trie.set(selectors, row.selector, String(seq), work);
        if (row.token) spent = this.trie.set(spent, `${row.token}\0${row.nonce}`, "1", work);
      }
      for (let i = 0; i < liveP; i += 1)
        project = this.trie.set(project, `src/${i}.ts`, `content-${i}`, work);
      roots = {
        ...roots,
        selectors: selectors!,
        spent: spent ?? this.trie.set(null, "empty", "1", work),
        project: project!,
      };
    }
    const head = encode(record(H - 1, replay, liveP));
    roots.head = digest("t1-head-v1", head, work);
    durableWrite(join(this.root, `head-${roots.head.slice(3)}.bin`), head, work);
    this.installCheckpoint(roots, H - 1, work);
  }
  private installCheckpoint(
    roots: Roots,
    seq: number,
    work: Work,
    tailGeneration = 0,
    cut?: string,
  ): void {
    const descriptor = encode({ revision: 1, seq, roots, tailGeneration });
    const id = digest("t1-checkpoint-v1", descriptor, work);
    durableWrite(join(this.root, `checkpoint-${id.slice(3)}.bin`), descriptor, work);
    if (cut === "before-current") process.exit(73);
    durableWrite(join(this.root, "CURRENT"), encode({ checkpointId: id }), work);
    if (cut === "after-current") process.exit(74);
  }
  descriptor(work: Work): { seq: number; roots: Roots; tailGeneration: number } {
    const current = decode<{ checkpointId: string }>(read(join(this.root, "CURRENT"), work), work);
    const bytes = read(join(this.root, `checkpoint-${current.checkpointId.slice(3)}.bin`), work);
    if (digest("t1-checkpoint-v1", bytes, work) !== current.checkpointId)
      throw new Error("checkpoint hash mismatch");
    return decode(bytes, work);
  }
  append(row: RecordV1, work: Work): void {
    if (row.token !== null && this.isSpent(`${row.token}\0${row.nonce}`, work))
      throw new Error("spent replay key");
    const generation = this.descriptor(work).tailGeneration;
    durableWrite(
      join(this.root, "tail", String(generation), `${row.seq.toString().padStart(8, "0")}.bin`),
      encode(row),
      work,
    );
  }
  private tailRows(current: { seq: number; tailGeneration: number }, work: Work): RecordV1[] {
    const tailDirectory = join(this.root, "tail", String(current.tailGeneration));
    return list(tailDirectory, work)
      .map((name) => decode<RecordV1>(read(join(tailDirectory, name), work), work))
      .filter((row) => row.seq > current.seq);
  }
  recover(work: Work): RecordV1 {
    const descriptor = this.descriptor(work);
    const headBytes = read(join(this.root, `head-${descriptor.roots.head.slice(3)}.bin`), work);
    if (digest("t1-head-v1", headBytes, work) !== descriptor.roots.head)
      throw new Error("head hash mismatch");
    let head = decode<RecordV1>(headBytes, work);
    for (const row of this.tailRows(descriptor, work)) {
      if (row.seq !== head.seq + 1) throw new Error("accepted tail gap");
      head = row;
    }
    return head;
  }
  lookup(selector: string, work: Work): number | null {
    const current = this.descriptor(work);
    const tail = this.tailRows(current, work).find((row) => row.selector === selector);
    if (tail !== undefined) return tail.seq;
    const { roots } = current;
    if (this.layout === "rooted-index") {
      const value = this.trie.get(roots.selectors, selector, work);
      return value === null ? null : Number(value);
    }
    const bytes = read(join(this.root, `selectors-${roots.selectors.slice(3)}.bin`), work);
    if (digest("t1-selectors-flat-v1", bytes, work) !== roots.selectors)
      throw new Error("selector snapshot hash mismatch");
    const values = decode<Record<string, number>>(bytes, work);
    return values[selector] ?? null;
  }
  isSpent(replayKey: string, work: Work): boolean {
    const descriptor = this.descriptor(work);
    if (
      this.tailRows(descriptor, work).some(
        (row) => row.token !== null && `${row.token}\0${row.nonce}` === replayKey,
      )
    )
      return true;
    if (this.layout === "rooted-index") {
      return this.trie.get(descriptor.roots.spent, replayKey, work) !== null;
    }
    const bytes = read(join(this.root, `spent-${descriptor.roots.spent.slice(3)}.bin`), work);
    if (digest("t1-spent-flat-v1", bytes, work) !== descriptor.roots.spent)
      throw new Error("spent snapshot hash mismatch");
    return decode<Record<string, true>>(bytes, work)[replayKey] === true;
  }
  projectValue(path: string, work: Work): string | null {
    const current = this.descriptor(work);
    const tail = this.tailRows(current, work);
    if (path === "src/0.ts" && tail.length > 0) return tail.at(-1)!.sourceRoot;
    if (this.layout === "rooted-index") return this.trie.get(current.roots.project, path, work);
    const bytes = read(join(this.root, `project-${current.roots.project.slice(3)}.bin`), work);
    if (digest("t1-project-flat-v1", bytes, work) !== current.roots.project)
      throw new Error("project snapshot hash mismatch");
    return decode<Record<string, string>>(bytes, work)[path] ?? null;
  }
  checkpoint(work: Work, cut?: string): void {
    const current = this.descriptor(work);
    const tail = this.tailRows(current, work);
    let roots = current.roots;
    let seq = current.seq;
    if (this.layout === "rooted-index") {
      for (const row of tail) {
        if (row.seq !== seq + 1) throw new Error("accepted checkpoint tail gap");
        roots = {
          ...roots,
          selectors: this.trie.set(roots.selectors, row.selector, String(row.seq), work),
          spent:
            row.token === null
              ? roots.spent
              : this.trie.set(roots.spent, `${row.token}\0${row.nonce}`, "1", work),
          project: this.trie.set(roots.project, "src/0.ts", row.sourceRoot, work),
        };
        seq = row.seq;
      }
    } else if (tail.length > 0) {
      const loadFlat = <T>(name: string, id: string): T => {
        const bytes = read(join(this.root, `${name}-${id.slice(3)}.bin`), work);
        if (digest(`t1-${name}-flat-v1`, bytes, work) !== id)
          throw new Error(`${name} snapshot hash mismatch`);
        return decode<T>(bytes, work);
      };
      const selectors = loadFlat<Record<string, number>>("selectors", roots.selectors);
      const spent = loadFlat<Record<string, true>>("spent", roots.spent);
      const project = loadFlat<Record<string, string>>("project", roots.project);
      for (const row of tail) {
        if (row.seq !== seq + 1) throw new Error("accepted checkpoint tail gap");
        selectors[row.selector] = row.seq;
        if (row.token) spent[`${row.token}\0${row.nonce}`] = true;
        project["src/0.ts"] = row.sourceRoot;
        seq = row.seq;
      }
      for (const [name, value] of Object.entries({ selectors, spent, project })) {
        const bytes = encode(value);
        const id = digest(`t1-${name}-flat-v1`, bytes, work);
        durableWrite(join(this.root, `${name}-${id.slice(3)}.bin`), bytes, work);
        roots = { ...roots, [name]: id };
      }
    }
    if (tail.length > 0) {
      const head = encode(tail.at(-1)!);
      const headId = digest("t1-head-v1", head, work);
      durableWrite(join(this.root, `head-${headId.slice(3)}.bin`), head, work);
      roots = { ...roots, head: headId };
    }
    const nextTailGeneration = current.tailGeneration + 1;
    ensure(join(this.root, "tail", String(nextTailGeneration)));
    syncDirectory(join(this.root, "tail"), work);
    this.installCheckpoint(roots, seq, work, nextTailGeneration, cut);
  }
}

const worker = process.argv[2] === "--crash-worker";
if (worker) {
  const [, , , root, layout, cut] = process.argv;
  new Candidate(root!, layout as Candidate["layout"]).checkpoint(emptyWork(), cut!);
  process.exit(0);
}

if (process.argv[1] !== fileURLToPath(import.meta.url)) {
  // Imported by another throwaway model.
} else {
  const output = process.argv[2];
  if (!output) throw new Error("usage: ...t1-history-durable-prototype.ts OUTPUT.json");
  const startedAt = new Date().toISOString();
  const cases: unknown[] = [];
  for (const dimension of [
    { name: "H", values: [16, 64, 256], base: { H: 16, T: 4, replay: 8, liveP: 32 } },
    { name: "T", values: [0, 4, 16], base: { H: 128, T: 0, replay: 8, liveP: 32 } },
    { name: "replay", values: [0, 32, 128], base: { H: 256, T: 4, replay: 0, liveP: 32 } },
    { name: "liveP", values: [16, 64, 256], base: { H: 128, T: 4, replay: 8, liveP: 16 } },
  ] as const) {
    for (const value of dimension.values) {
      const params = { ...dimension.base, [dimension.name]: value };
      for (const layout of ["current-scan", "flat-checkpoint", "rooted-index"] as const) {
        const root = mkdtempSync(join(tmpdir(), `karst-t1-history-${layout}-`));
        try {
          const store =
            layout === "current-scan" ? new CurrentScan(root) : new Candidate(root, layout);
          const initialization = measured("initialization", (work) =>
            store.initialize(params.H, params.replay, params.liveP, work),
          );
          const tailAppend = measured("tail-appends", (work) => {
            for (let offset = 0; offset < params.T; offset += 1)
              store.append(record(params.H + offset, params.replay, params.liveP), work);
          });
          const recovery = measured("recovery", (work) => store.recover(work));
          const historyLookup = measured("history-lookup", (work) =>
            store.lookup("revision-00000000", work),
          );
          const firstEdit =
            store instanceof Candidate
              ? measured("checkpoint-triggering-edit", (work) => {
                  const head = store.recover(work);
                  store.append(
                    {
                      ...record(head.seq + 1, 0, params.liveP),
                      sourceRoot: `project-${params.liveP}-edited`,
                      token: "fresh-token",
                      nonce: "fresh-nonce",
                    },
                    work,
                  );
                  store.checkpoint(work);
                  if (!store.isSpent("fresh-token\0fresh-nonce", work))
                    throw new Error("checkpoint hid replay consumption");
                  if (
                    store.lookup(`revision-${(head.seq + 1).toString().padStart(8, "0")}`, work) !==
                    head.seq + 1
                  )
                    throw new Error("checkpoint hid selector");
                  if (store.projectValue("src/0.ts", work) !== `project-${params.liveP}-edited`)
                    throw new Error("checkpoint hid project edit");
                })
              : null;
          const checkpoint = measured("checkpoint", (work) => store.checkpoint(work));
          cases.push({
            dimension: dimension.name,
            value,
            params,
            layout,
            initialization,
            tailAppend,
            recovery,
            historyLookup,
            firstEdit,
            checkpoint,
            outputBytes: fileSize(root),
          });
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    }
  }

  const crash: unknown[] = [];
  for (const layout of ["flat-checkpoint", "rooted-index"] as const) {
    for (const cut of ["before-current", "after-current"] as const) {
      const root = mkdtempSync(join(tmpdir(), `karst-t1-crash-${layout}-`));
      try {
        const store = new Candidate(root, layout);
        store.initialize(16, 8, 16, emptyWork());
        store.append(
          { ...record(16, 0, 16), token: "crash-token", nonce: "crash-nonce" },
          emptyWork(),
        );
        let status = 0;
        try {
          execFileSync(
            process.execPath,
            [
              "--import",
              "tsx",
              fileURLToPath(import.meta.url),
              "--crash-worker",
              root,
              layout,
              cut,
            ],
            { stdio: "ignore" },
          );
        } catch (error) {
          status = (error as { status?: number }).status ?? -1;
        }
        const reopened = new Candidate(root, layout);
        const recovered = measured("crash-recovery", (work) => reopened.recover(work));
        const expected = 16;
        if (recovered.value.seq !== expected) throw new Error(`wrong selected head after ${cut}`);
        if (!reopened.isSpent("crash-token\0crash-nonce", emptyWork()))
          throw new Error("recovered state hid spent replay key");
        let replayRejected = false;
        try {
          reopened.append(
            { ...record(17, 0, 16), token: "crash-token", nonce: "crash-nonce" },
            emptyWork(),
          );
        } catch {
          replayRejected = true;
        }
        if (!replayRejected) throw new Error("recovered state admitted spent replay key");
        reopened.append(
          {
            ...record(expected + 1, 0, 16),
            sourceRoot: "project-16-edited",
            token: "edit-token",
            nonce: "edit-nonce",
          },
          emptyWork(),
        );
        reopened.checkpoint(emptyWork());
        const restarted = new Candidate(root, layout);
        const afterEdit = measured("post-crash-edit-restart-recovery", (work) =>
          restarted.recover(work),
        );
        if (afterEdit.value.seq !== expected + 1) throw new Error("accepted tail was hidden");
        const controls = measured("post-crash-controls", (work) => ({
          selector: restarted.lookup("revision-00000017", work),
          project: restarted.projectValue("src/0.ts", work),
          replayRejected: restarted.isSpent("edit-token\0edit-nonce", work),
        }));
        if (
          controls.value.selector !== 17 ||
          controls.value.project !== "project-16-edited" ||
          !controls.value.replayRejected
        )
          throw new Error("post-crash checkpoint controls failed");
        const expectedStatus = cut === "before-current" ? 73 : 74;
        if (status !== expectedStatus) throw new Error(`wrong crash worker status: ${status}`);
        crash.push({
          layout,
          cut,
          workerExitStatus: status,
          expectedSelectedSeq: expected,
          recoveredReplayRejected: replayRejected,
          recovered,
          afterEdit,
          controls,
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }

  writeFileSync(
    output,
    JSON.stringify(
      {
        schema: "karst.t1-history-durable-prototype.v1",
        startedAt,
        completedAt: new Date().toISOString(),
        revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        command: `${process.execPath} --import tsx ${fileURLToPath(import.meta.url)} ${output}`,
        scope:
          "throwaway decision model using real files, fsync, atomic rename and @karst/crypto; not the production accepted-history codec",
        cases,
        crash,
      },
      null,
      2,
    ),
  );
}
