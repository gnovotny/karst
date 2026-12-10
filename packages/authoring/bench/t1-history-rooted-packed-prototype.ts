/** THROWAWAY PROTOTYPE: joins rooted metadata, transaction packs, and checkpoint crash cuts. */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Session } from "node:inspector";
import { hashCanonicalId } from "@karst/crypto";
import {
  Candidate,
  emptyWork,
  measured,
  record,
  type Work,
} from "./t1-history-durable-prototype.js";

type Value = { key: string; payload: string } | null;
type Ref = { id: string; segment: string; offset: number; length: number };
type Node = { value: Value; children: Record<string, string> };
type Staged = { node: Node; links: Record<string, Ref> };
type Roots = { head: string; selectors: Ref; spent: Ref; project: Ref };
type Row = ReturnType<typeof record>;
const enc = new TextEncoder();
let active: Work | null = null;
const bytes = (value: unknown): Uint8Array => {
  const out = enc.encode(JSON.stringify(value));
  if (active) active.encodedBytes += out.length;
  return out;
};
const hash = (domain: string, value: Uint8Array, work: Work): string => {
  work.hashes++;
  return hashCanonicalId("b3:", new Uint8Array([...enc.encode(domain), 0, ...value]));
};
const decode = <T>(value: Uint8Array, work: Work): T => {
  work.decodes++;
  return JSON.parse(new TextDecoder().decode(value)) as T;
};
const ensure = (path: string): void => {
  mkdirSync(path, { recursive: true });
};
const syncDir = (path: string, work: Work): void => {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
    work.fsyncs++;
  } finally {
    closeSync(fd);
  }
};
const write = (path: string, value: Uint8Array, work: Work): void => {
  ensure(dirname(path));
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeFileSync(fd, value);
    work.writes++;
    work.bytesWritten += value.length;
    fsyncSync(fd);
    work.fsyncs++;
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  syncDir(dirname(path), work);
};
const read = (path: string, work: Work): Uint8Array => {
  const value = readFileSync(path);
  work.reads++;
  work.bytesRead += value.length;
  return value;
};
const list = (path: string, work: Work): string[] => {
  const out = readdirSync(path).sort();
  work.directoryEntries += out.length;
  return out;
};
const inspector = new Session();
inspector.connect();
const inspectorPost = <T>(method: string, params?: object): T => {
  let result: T | undefined;
  let failure: Error | null = null;
  inspector.post(method, params ?? {}, (error, value) => {
    failure = error;
    result = value as T;
  });
  if (failure) throw failure;
  if (result === undefined) throw new Error(`inspector callback was not synchronous: ${method}`);
  return result;
};
const sampledBytes = (node: { selfSize: number; children?: readonly any[] }): number =>
  node.selfSize + (node.children ?? []).reduce((sum, child) => sum + sampledBytes(child), 0);
const measure = <T>(operation: string, fn: (work: Work) => T) => {
  inspectorPost("HeapProfiler.startSampling", {
    samplingInterval: 1024,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  const result = measured(operation, (work) => {
    active = work;
    try {
      return fn(work);
    } finally {
      active = null;
    }
  });
  const profile = inspectorPost<{
    profile: { head: { selfSize: number; children?: readonly any[] } };
  }>("HeapProfiler.stopSampling");
  return { ...result, sampledV8AllocationBytes: sampledBytes(profile.profile.head) };
};

class PackedTrie {
  private staged = new Map<string, Staged>();
  private pack = 0;
  private readonly namespace = globalThis.crypto.randomUUID();
  constructor(private root: string) {
    ensure(join(root, "packs"));
  }
  private logical(node: Node, work: Work): string {
    return hash(
      "t1-history-trie-v1",
      bytes({
        value: node.value,
        children: Object.fromEntries(Object.entries(node.children).sort()),
      }),
      work,
    );
  }
  private load(ref: Ref | null, work: Work): Staged {
    if (ref === null) return { node: { value: null, children: {} }, links: {} };
    const staged = this.staged.get(ref.id);
    if (staged) return staged;
    const fd = openSync(join(this.root, "packs", ref.segment), "r");
    const page = new Uint8Array(ref.length);
    try {
      if (readSync(fd, page, 0, ref.length, ref.offset) !== ref.length)
        throw new Error("short packed node");
    } finally {
      closeSync(fd);
    }
    work.reads++;
    work.bytesRead += page.length;
    const envelope = decode<{ node: Node; links: Record<string, Ref> }>(page, work);
    if (this.logical(envelope.node, work) !== ref.id)
      throw new Error("packed logical node hash mismatch");
    for (const [edge, id] of Object.entries(envelope.node.children))
      if (envelope.links[edge]?.id !== id) throw new Error("packed child locator mismatch");
    return envelope;
  }
  private store(value: Staged, work: Work): Ref {
    const id = this.logical(value.node, work);
    const existing = this.staged.get(id);
    if (!existing) this.staged.set(id, value);
    return { id, segment: "", offset: 0, length: 0 };
  }
  private key(text: string, work: Work): string {
    return hash("t1-history-key-v1", enc.encode(text), work).slice(3, 11);
  }
  set(root: Ref | null, keyText: string, payload: string, work: Work): Ref {
    const key = this.key(keyText, work);
    const visit = (ref: Ref | null, depth: number): Ref => {
      const current = this.load(ref, work);
      if (depth === key.length) {
        if (current.node.value && current.node.value.key !== keyText)
          throw new Error("truncated trie key collision");
        return this.store(
          {
            node: { value: { key: keyText, payload }, children: current.node.children },
            links: current.links,
          },
          work,
        );
      }
      const edge = key[depth]!;
      const child = visit(current.links[edge] ?? null, depth + 1);
      return this.store(
        {
          node: {
            value: current.node.value,
            children: { ...current.node.children, [edge]: child.id },
          },
          links: { ...current.links, [edge]: child },
        },
        work,
      );
    };
    return visit(root, 0);
  }
  get(root: Ref, keyText: string, work: Work): string | null {
    const key = this.key(keyText, work);
    let ref: Ref | null = root;
    for (let depth = 0; depth <= key.length; depth++) {
      const current = this.load(ref, work);
      if (depth === key.length)
        return current.node.value?.key === keyText ? current.node.value.payload : null;
      ref = current.links[key[depth]!] ?? null;
      if (!ref) return null;
    }
    return null;
  }
  flush(roots: readonly Ref[], work: Work): Ref[] {
    if (this.staged.size === 0) return [...roots];
    const segment = `pack-${this.namespace}-${String(this.pack++).padStart(8, "0")}.bin`;
    const order = [...this.staged.entries()];
    let locations = new Map<string, Ref>();
    let converged = false;
    for (let round = 0; round < 12; round++) {
      let offset = 0;
      const next = new Map<string, Ref>();
      for (const [id, value] of order) {
        const links = Object.fromEntries(
          Object.entries(value.links).map(([edge, ref]) => [
            edge,
            this.staged.has(ref.id)
              ? (locations.get(ref.id) ?? { id: ref.id, segment, offset: 0, length: 0 })
              : ref,
          ]),
        );
        const length = bytes({ node: value.node, links }).length;
        next.set(id, { id, segment, offset, length });
        offset += length + 1;
      }
      const stable = [...next].every(
        ([id, ref]) => JSON.stringify(ref) === JSON.stringify(locations.get(id)),
      );
      locations = next;
      if (stable) {
        converged = true;
        break;
      }
    }
    if (!converged) throw new Error("packed locator layout did not converge");
    const chunks = order.map(([, value]) =>
      bytes({
        node: value.node,
        links: Object.fromEntries(
          Object.entries(value.links).map(([edge, ref]) => [
            edge,
            this.staged.has(ref.id) ? locations.get(ref.id)! : ref,
          ]),
        ),
      }),
    );
    write(
      join(this.root, "packs", segment),
      enc.encode(chunks.map((chunk) => new TextDecoder().decode(chunk)).join("\n") + "\n"),
      work,
    );
    const result = roots.map((ref) => locations.get(ref.id) ?? ref);
    this.staged.clear();
    return result;
  }
}

class PackedHistory {
  trie: PackedTrie;
  constructor(readonly root: string) {
    ensure(join(root, "tail", "0"));
    this.trie = new PackedTrie(root);
  }
  initialize(H: number, replay: number, liveP: number, work: Work): void {
    let selectors: Ref | null = null,
      spent: Ref | null = null,
      project: Ref | null = null;
    for (let seq = 0; seq < H; seq++) {
      const row = record(seq, replay, liveP);
      selectors = this.trie.set(selectors, row.selector, String(seq), work);
      if (row.token) spent = this.trie.set(spent, `${row.token}\0${row.nonce}`, "1", work);
    }
    for (let i = 0; i < liveP; i++)
      project = this.trie.set(project, `src/${i}.ts`, `content-${i}`, work);
    spent ??= this.trie.set(null, "empty", "1", work);
    [selectors, spent, project] = this.trie.flush([selectors!, spent, project!], work);
    const headBytes = bytes(record(H - 1, replay, liveP));
    const head = hash("t1-head-v1", headBytes, work);
    write(join(this.root, `head-${head.slice(3)}.bin`), headBytes, work);
    this.install({ head, selectors, spent, project }, H - 1, 0, work);
  }
  private install(
    roots: Roots,
    seq: number,
    tailGeneration: number,
    work: Work,
    cut?: string,
  ): void {
    const value = bytes({ revision: 1, seq, roots, tailGeneration });
    const id = hash("t1-checkpoint-v1", value, work);
    write(join(this.root, `checkpoint-${id.slice(3)}.bin`), value, work);
    if (cut === "before-current") process.exit(73);
    write(join(this.root, "CURRENT"), bytes({ checkpointId: id }), work);
    if (cut === "after-current") process.exit(74);
  }
  descriptor(work: Work): { seq: number; roots: Roots; tailGeneration: number } {
    const current = decode<{ checkpointId: string }>(read(join(this.root, "CURRENT"), work), work);
    const value = read(join(this.root, `checkpoint-${current.checkpointId.slice(3)}.bin`), work);
    if (hash("t1-checkpoint-v1", value, work) !== current.checkpointId)
      throw new Error("checkpoint hash mismatch");
    return decode(value, work);
  }
  private tail(current: { seq: number; tailGeneration: number }, work: Work): Row[] {
    const dir = join(this.root, "tail", String(current.tailGeneration));
    return list(dir, work)
      .map((name) => decode<Row>(read(join(dir, name), work), work))
      .filter((row) => row.seq > current.seq);
  }
  isSpent(key: string, work: Work): boolean {
    const current = this.descriptor(work);
    return (
      this.tail(current, work).some((row) => row.token && `${row.token}\0${row.nonce}` === key) ||
      this.trie.get(current.roots.spent, key, work) !== null
    );
  }
  append(row: Row, work: Work): void {
    if (row.token && this.isSpent(`${row.token}\0${row.nonce}`, work))
      throw new Error("spent replay key");
    const current = this.descriptor(work);
    write(
      join(
        this.root,
        "tail",
        String(current.tailGeneration),
        `${String(row.seq).padStart(8, "0")}.bin`,
      ),
      bytes(row),
      work,
    );
  }
  recover(work: Work): Row {
    const current = this.descriptor(work);
    const headBytes = read(join(this.root, `head-${current.roots.head.slice(3)}.bin`), work);
    if (hash("t1-head-v1", headBytes, work) !== current.roots.head)
      throw new Error("head hash mismatch");
    let head = decode<Row>(headBytes, work);
    for (const row of this.tail(current, work)) {
      if (row.seq !== head.seq + 1) throw new Error("tail gap");
      head = row;
    }
    return head;
  }
  lookup(key: string, work: Work): number | null {
    const current = this.descriptor(work);
    const row = this.tail(current, work).find((value) => value.selector === key);
    if (row) return row.seq;
    const value = this.trie.get(current.roots.selectors, key, work);
    return value === null ? null : Number(value);
  }
  project(path: string, work: Work): string | null {
    const current = this.descriptor(work);
    const tail = this.tail(current, work);
    if (path === "src/0.ts" && tail.length) return tail.at(-1)!.sourceRoot;
    return this.trie.get(current.roots.project, path, work);
  }
  checkpoint(work: Work, cut?: string): void {
    const current = this.descriptor(work);
    const tail = this.tail(current, work);
    let { selectors, spent, project } = current.roots;
    let seq = current.seq;
    for (const row of tail) {
      if (row.seq !== seq + 1) throw new Error("tail gap");
      selectors = this.trie.set(selectors, row.selector, String(row.seq), work);
      if (row.token) spent = this.trie.set(spent, `${row.token}\0${row.nonce}`, "1", work);
      project = this.trie.set(project, "src/0.ts", row.sourceRoot, work);
      seq = row.seq;
    }
    [selectors, spent, project] = this.trie.flush([selectors, spent, project], work);
    let head = current.roots.head;
    if (tail.length) {
      const value = bytes(tail.at(-1));
      head = hash("t1-head-v1", value, work);
      write(join(this.root, `head-${head.slice(3)}.bin`), value, work);
    }
    const next = current.tailGeneration + 1;
    ensure(join(this.root, "tail", String(next)));
    syncDir(join(this.root, "tail"), work);
    this.install({ head, selectors, spent, project }, seq, next, work, cut);
  }
}

const worker = process.argv[2] === "--worker";
if (worker) {
  const [, , , root, cut] = process.argv;
  new PackedHistory(root!).checkpoint(emptyWork(), cut);
  process.exit(0);
}
const output = process.argv[2];
if (!output) throw new Error("output required");
const startedAt = new Date().toISOString();
const cases: unknown[] = [];
for (const axis of [
  { name: "H", values: [16, 64, 256], base: { H: 16, T: 4 } },
  { name: "T", values: [0, 4, 16], base: { H: 64, T: 0 } },
] as const)
  for (const value of axis.values)
    for (const layout of ["rooted-file", "rooted-packed"] as const) {
      const p = { ...axis.base, [axis.name]: value, replay: 8, liveP: 32 };
      const root = mkdtempSync(join(tmpdir(), `karst-t1-${layout}-`));
      try {
        const store =
          layout === "rooted-file" ? new Candidate(root, "rooted-index") : new PackedHistory(root);
        const initialization = measure("initialization", (w) =>
          store.initialize(p.H, p.replay, p.liveP, w),
        );
        const roots = store.descriptor(emptyWork()).roots;
        for (let i = 0; i < p.T; i++) store.append(record(p.H + i, p.replay, p.liveP), emptyWork());
        const recovery = measure("recovery", (w) =>
          (layout === "rooted-file"
            ? new Candidate(root, "rooted-index")
            : new PackedHistory(root)
          ).recover(w),
        );
        const lookup = measure("lookup", (w) =>
          (layout === "rooted-file"
            ? new Candidate(root, "rooted-index")
            : new PackedHistory(root)
          ).lookup("revision-00000000", w),
        );
        const edit = measure("checkpoint-edit", (w) => {
          const head = store.recover(w);
          store.append(
            {
              ...record(head.seq + 1, 0, p.liveP),
              sourceRoot: `project-${p.liveP}-edited`,
              token: "fresh",
              nonce: "nonce",
            },
            w,
          );
          store.checkpoint(w);
        });
        const reopened =
          layout === "rooted-file" ? new Candidate(root, "rooted-index") : new PackedHistory(root);
        const postControls = measure("post-checkpoint-controls", (w) => ({
          head: reopened.recover(w).seq,
          selector: reopened.lookup(`revision-${String(p.H + p.T).padStart(8, "0")}`, w),
          project:
            reopened instanceof Candidate
              ? reopened.projectValue("src/0.ts", w)
              : reopened.project("src/0.ts", w),
          spent: reopened.isSpent("fresh\0nonce", w),
        }));
        if (
          postControls.value.head !== p.H + p.T ||
          postControls.value.selector !== p.H + p.T ||
          postControls.value.project !== `project-${p.liveP}-edited` ||
          !postControls.value.spent
        )
          throw new Error("post-checkpoint metadata controls failed");
        const afterRoots = reopened.descriptor(emptyWork()).roots;
        const logical = (root: string | Ref) => (typeof root === "string" ? root : root.id);
        cases.push({
          axis: axis.name,
          value,
          p,
          layout,
          initialization,
          recovery,
          lookup,
          edit,
          postControls,
          logicalRoots: {
            selectors: logical(roots.selectors),
            spent: logical(roots.spent),
            project: logical(roots.project),
          },
          postCheckpointLogicalRoots: {
            selectors: logical(afterRoots.selectors),
            spent: logical(afterRoots.spent),
            project: logical(afterRoots.project),
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
for (const axis of ["H", "T"]) {
  for (const value of [
    ...new Set((cases as any[]).filter((c) => c.axis === axis).map((c) => c.value)),
  ]) {
    const pair = (cases as any[]).filter((c) => c.axis === axis && c.value === value);
    if (
      JSON.stringify(pair[0].logicalRoots) !== JSON.stringify(pair[1].logicalRoots) ||
      JSON.stringify(pair[0].postCheckpointLogicalRoots) !==
        JSON.stringify(pair[1].postCheckpointLogicalRoots)
    )
      throw new Error("packed logical roots diverged");
  }
}
const crash: unknown[] = [];
for (const cut of ["before-current", "after-current"]) {
  const root = mkdtempSync(join(tmpdir(), "karst-t1-packed-crash-"));
  try {
    const store = new PackedHistory(root);
    store.initialize(16, 8, 16, emptyWork());
    store.append({ ...record(16, 0, 16), token: "crash", nonce: "nonce" }, emptyWork());
    let status = 0;
    try {
      execFileSync(
        process.execPath,
        ["--import", "tsx", fileURLToPath(import.meta.url), "--worker", root, cut],
        { stdio: "ignore" },
      );
    } catch (error) {
      status = (error as { status?: number }).status ?? -1;
    }
    const reopened = new PackedHistory(root);
    const head = reopened.recover(emptyWork());
    let rejected = false;
    try {
      reopened.append({ ...record(17, 0, 16), token: "crash", nonce: "nonce" }, emptyWork());
    } catch {
      rejected = true;
    }
    if (status !== (cut === "before-current" ? 73 : 74) || head.seq !== 16 || !rejected)
      throw new Error("packed crash control failed");
    reopened.append(
      { ...record(17, 0, 16), sourceRoot: "project-16-edited", token: "fresh", nonce: "nonce" },
      emptyWork(),
    );
    reopened.checkpoint(emptyWork());
    const final = new PackedHistory(root);
    const controls = {
      head: final.recover(emptyWork()).seq,
      selector: final.lookup("revision-00000017", emptyWork()),
      project: final.project("src/0.ts", emptyWork()),
      spent: final.isSpent("fresh\0nonce", emptyWork()),
    };
    if (
      controls.head !== 17 ||
      controls.selector !== 17 ||
      controls.project !== "project-16-edited" ||
      !controls.spent
    )
      throw new Error("packed post-crash controls failed");
    crash.push({ cut, status, recovered: head.seq, replayRejected: rejected, controls });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
writeFileSync(
  output,
  JSON.stringify(
    {
      schema: "karst.t1-history-rooted-packed.v1",
      startedAt,
      completedAt: new Date().toISOString(),
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      command: `${process.execPath} --import tsx ${fileURLToPath(import.meta.url)} ${output}`,
      cases,
      crash,
    },
    null,
    2,
  ),
);
