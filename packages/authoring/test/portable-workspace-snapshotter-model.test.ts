/**
 * Model-based differential test of the portable workspace snapshotter. An in-memory filesystem
 * with a controlled clock and timestamp granule moves inode, size, mode and the coarse mtime and
 * ctime as POSIX does, and a seeded schedule interleaves writes with the snapshotter's own
 * filesystem calls. Each result is checked against the folder states that existed during the
 * call, and, once writes stop, against a fresh snapshotter that reads every file.
 *
 * The accepted residue: a change that leaves a file's or a directory's stat fingerprint unchanged
 * (same size, same timestamp granule) after the snapshotter observed it may be missed by the call
 * it lands in and is reported by the next scan that finds the folder valid (the watcher's hint
 * starts it once the call in flight settles). Such a change is allowed, in a call or between
 * calls, when at least half a second of the two-second window is left: the folder stays valid,
 * every later step is prompt, the call is checked as any other, and the capture after it must be
 * exact. Otherwise the model moves the clock to the next granule first. The scheduled cases below
 * start the next scan after the window.
 *
 * Deterministic schedules then place one write at a chosen filesystem call each: inside a capture
 * between its passes, or between calls so that only one stat field tells the change apart.
 */
import { afterEach, describe, expect, test, vi } from "vitest";

import type { NativeWorkspaceCaptureAttemptV2 } from "../src/native-workspace-binding-contracts.js";
import { createPortableSavedWorkspaceSnapshotterV2WithFs } from "../src/portable-workspace-snapshotter.js";
import {
  isSelectedSavedProjectAssetPathV2,
  isSelectedSavedProjectSourcePathV2,
  type SavedWorkspaceRevisionV2,
} from "../src/project-preparation-foundation.js";
import type {
  CanonicalManagedWorkspaceRoot,
  WorkspaceFileStat,
  WorkspaceLease,
  WorkspaceReadFs,
} from "../src/workspace-environment-contracts.js";

const SEEDS = 200;
const ROOTS: readonly CanonicalManagedWorkspaceRoot[] = Object.freeze([
  Object.freeze({ realPath: "/w/src", projectPathPrefix: "src" }),
  Object.freeze({ realPath: "/w/public", projectPathPrefix: "public" }),
]);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52];
const SOURCE_NAMES = ["a.ts", "b.tsx", "c.css", "e.ts"] as const;
const DIRECTORY_NAMES = ["lib", "ui"] as const;

const random = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
};

interface NodeBase {
  readonly ino: bigint;
  mode: bigint;
  mtime: bigint;
  ctime: bigint;
  /** Read (file) or listed or stat'ed (directory) since its ctime last moved. */
  observed: boolean;
}
interface FileNode extends NodeBase {
  readonly kind: "file";
  bytes: Uint8Array;
}
interface DirectoryNode extends NodeBase {
  readonly kind: "directory";
  readonly children: Map<string, ModelNode>;
}
interface LinkNode extends NodeBase {
  readonly kind: "symlink";
}
type ModelNode = FileNode | DirectoryNode | LinkNode;

interface FolderState {
  readonly content: string;
  readonly valid: boolean;
}

type Operation = "lstat" | "readDirectory" | "readFile";

const fsError = (code: string): Error => Object.assign(new Error(code), { code });

const contentKey = (rows: [string, Uint8Array][]): string =>
  rows
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, bytes]) => `${path}=${Buffer.from(bytes).toString("hex")}`)
    .join("\n");

class ModelFs implements WorkspaceReadFs {
  clockNs = 1_700_000_000_000_000_000n;
  version = 0;
  readonly history: FolderState[] = [];
  writeProbability = 0;
  /** Steps of at most 1.2 ms: a capture a hint starts at once. */
  promptSteps = false;
  /** Let a write hit the residue instead of moving the clock past it. */
  allowResidue = false;
  residueHit = false;
  /** Runs at each filesystem call before it observes; a deterministic schedule writes here. */
  hook: ((operation: Operation, path: string) => void) | undefined;
  /** A fixed time per filesystem call in place of the seeded one. */
  fixedStepNs: bigint | undefined;
  readonly root: DirectoryNode;
  private nextIno = 1n;
  private readonly pendingAtomic: { directory: string; name: string }[] = [];

  constructor(
    private readonly next: () => number,
    readonly granuleNs: bigint,
    /** Files to create, as paths under `/w`; omitted, the seed picks them. */
    layout?: readonly string[],
  ) {
    this.root = this.directoryNode();
    const w = this.directoryNode();
    this.root.children.set("w", w);
    w.children.set("src", this.directoryNode());
    w.children.set("public", this.directoryNode());
    if (layout !== undefined) {
      for (const path of layout) this.place(path);
      this.history.push(this.state());
      return;
    }
    const src = this.directoryAt("/w/src")!;
    for (const name of SOURCE_NAMES) if (next() < 0.7) src.children.set(name, this.fileNode(name));
    if (next() < 0.5) src.children.set("notes.md", this.fileNode("notes.md"));
    if (next() < 0.6) {
      const lib = this.directoryNode();
      lib.children.set("d.ts", this.fileNode("d.ts"));
      src.children.set("lib", lib);
    }
    if (next() < 0.6)
      this.directoryAt("/w/public")!.children.set("logo.png", this.fileNode("logo.png"));
    this.history.push(this.state());
  }

  // --- WorkspaceReadFs -------------------------------------------------------------------------

  async realpath(path: string): Promise<string> {
    return path;
  }

  async readDirectory(path: string): Promise<readonly string[]> {
    this.step("readDirectory", path);
    const node = this.resolve(path, true);
    if (node.kind !== "directory") throw fsError("ENOTDIR");
    node.observed = true;
    return [...node.children.keys()];
  }

  async lstat(path: string): Promise<WorkspaceFileStat> {
    this.step("lstat", path);
    return this.statOf(path);
  }

  async readFile(path: string): Promise<Uint8Array> {
    this.step("readFile", path);
    const node = this.resolve(path, true);
    if (node.kind === "directory") throw fsError("EISDIR");
    if (node.kind !== "file") throw fsError("ENOENT");
    node.observed = true;
    return new Uint8Array(node.bytes);
  }

  // --- Folder model ----------------------------------------------------------------------------

  statOf(path: string): WorkspaceFileStat {
    const node = this.resolve(path, false);
    if (node.kind === "directory") node.observed = true;
    return {
      kind: node.kind === "file" ? "regular" : node.kind,
      dev: 1n,
      ino: node.ino,
      size:
        node.kind === "file" ? BigInt(node.bytes.byteLength) : node.kind === "symlink" ? 9n : 4096n,
      mtimeNs: node.mtime,
      ctimeNs: node.ctime,
      mode: node.mode,
    };
  }

  /** The folder's selected content and validity, as a full walk defines them. */
  state(): FolderState {
    const rows: [string, Uint8Array][] = [];
    let valid = true;
    const walk = (directory: DirectoryNode, prefix: string): void => {
      for (const [name, node] of directory.children) {
        const selected =
          isSelectedSavedProjectSourcePathV2(name) || isSelectedSavedProjectAssetPathV2(name);
        if (node.kind === "symlink" || (selected && node.kind !== "file")) valid = false;
        if (node.kind === "directory") walk(node, `${prefix}/${name}`);
        else if (node.kind === "file" && selected) rows.push([`${prefix}/${name}`, node.bytes]);
      }
    };
    for (const root of ROOTS) walk(this.directoryAt(root.realPath)!, root.projectPathPrefix);
    return { content: contentKey(rows), valid };
  }

  statesSince(version: number): readonly FolderState[] {
    return this.history.slice(version);
  }

  advance(ns: bigint): void {
    this.clockNs += ns;
  }

  private stamp(): bigint {
    return (this.clockNs / this.granuleNs) * this.granuleNs;
  }

  /** One filesystem call: time passes, and a write may land before it observes. */
  private step(operation: Operation, path: string): void {
    const roll = this.fixedStepNs === undefined ? this.next() * (this.promptSteps ? 0.9 : 1) : 0;
    this.advance(
      this.fixedStepNs ??
        (roll < 0.3
          ? 0n
          : roll < 0.55
            ? 50_000n
            : roll < 0.75
              ? 400_000n
              : roll < 0.9
                ? 1_200_000n
                : roll < 0.97
                  ? 600_000_000n
                  : 2_500_000_000n),
    );
    this.hook?.(operation, path);
    if (this.next() < this.writeProbability) this.mutate();
  }

  private resolve(path: string, follow: boolean): Exclude<ModelNode, LinkNode> | LinkNode {
    const segments = path.split("/").filter((segment) => segment !== "");
    let node: ModelNode = this.root;
    for (let index = 0; index < segments.length; index += 1) {
      if (node.kind === "symlink") throw fsError("ENOENT");
      if (node.kind !== "directory") throw fsError("ENOTDIR");
      const child: ModelNode | undefined = node.children.get(segments[index]!);
      if (child === undefined) throw fsError("ENOENT");
      node = child;
    }
    // Links point at a missing path, so following one finds nothing.
    if (follow && node.kind === "symlink") throw fsError("ENOENT");
    return node;
  }

  private directoryAt(path: string): DirectoryNode | undefined {
    try {
      const node = this.resolve(path, false);
      return node.kind === "directory" ? node : undefined;
    } catch {
      return undefined;
    }
  }

  private fileNode(name: string, bytes = this.content(name, undefined)): FileNode {
    const stamp = this.stamp();
    return {
      kind: "file",
      ino: this.nextIno++,
      mode: 0o100644n,
      mtime: stamp,
      ctime: stamp,
      observed: false,
      bytes,
    };
  }

  private place(path: string): void {
    const segments = path.split("/");
    let directory = this.directoryAt("/w")!;
    for (const segment of segments.slice(0, -1)) {
      let child = directory.children.get(segment);
      if (child === undefined) directory.children.set(segment, (child = this.directoryNode()));
      directory = child as DirectoryNode;
    }
    directory.children.set(segments.at(-1)!, this.fileNode(segments.at(-1)!));
  }

  private directoryNode(): DirectoryNode {
    const stamp = this.stamp();
    return {
      kind: "directory",
      ino: this.nextIno++,
      mode: 0o040755n,
      mtime: stamp,
      ctime: stamp,
      observed: false,
      children: new Map(),
    };
  }

  /** Bytes for `name`; `sameSizeAs` keeps the length, so only the bytes and timestamps differ. */
  private content(fileName: string, sameSizeAs: Uint8Array | undefined): Uint8Array {
    const name = fileName.replace(/~$/u, "");
    const digit = Math.floor(this.next() * 4);
    const wide = sameSizeAs === undefined ? this.next() < 0.5 : undefined;
    const repeat = (base: number) =>
      sameSizeAs !== undefined ? sameSizeAs.byteLength - base : wide === true ? 2 : 1;
    if (name.endsWith(".png")) {
      return Uint8Array.from([...PNG, ...Array.from({ length: repeat(PNG.length) }, () => digit)]);
    }
    const head = name.endsWith(".css") ? ".x{color:#" : "export const v = ";
    const tail = name.endsWith(".css") ? "}\n" : ";\n";
    const count = repeat(head.length + tail.length);
    return new TextEncoder().encode(`${head}${String(digit).repeat(Math.max(count, 0))}${tail}`);
  }

  /** A change that would leave an observed fingerprint unchanged: the residue. */
  private beforeChange(node: ModelNode): void {
    if (!node.observed || this.stamp() !== node.ctime) return;
    // The next scan must start within the two-second window, measured from the granule's start,
    // so every later step is prompt; half a second of the window must be left. Once one is
    // pending, moving the clock would spend its window, so later ones are taken as they come.
    if (this.allowResidue && (this.residueHit || this.clockNs - this.stamp() < 1_500_000_000n)) {
      this.residueHit = this.promptSteps = true;
    } else this.clockNs = (this.clockNs / this.granuleNs + 1n) * this.granuleNs;
  }

  /**
   * A scripted write: new bytes of the same size or of another size. `keepMtime` sets the old
   * mtime back, as `utimes` does; ctime moves either way.
   */
  write(path: string, size: "same" | "other", keepMtime = false): void {
    const node = this.resolve(path, false);
    if (node.kind !== "file") throw new Error(`no file at ${path}`);
    const name = path.slice(path.lastIndexOf("/") + 1);
    let bytes: Uint8Array;
    do bytes = this.content(name, size === "same" ? node.bytes : undefined);
    while (
      size === "same"
        ? Buffer.from(bytes).equals(node.bytes)
        : bytes.byteLength === node.bytes.byteLength
    );
    const mtime = node.mtime;
    node.bytes = bytes;
    node.mtime = node.ctime = this.stamp();
    if (keepMtime) node.mtime = mtime;
    node.observed = false;
    this.commit();
  }

  /** A scripted atomic save: bytes of the same size under a new inode, renamed over `path`. */
  atomicSave(path: string): void {
    const slash = path.lastIndexOf("/");
    const directory = this.directoryAt(path.slice(0, slash))!;
    const name = path.slice(slash + 1);
    const old = directory.children.get(name) as FileNode;
    let replacement: FileNode;
    do replacement = this.fileNode(name, this.content(name, old.bytes));
    while (Buffer.from(replacement.bytes).equals(old.bytes));
    directory.children.set(name, replacement);
    directory.mtime = directory.ctime = this.stamp();
    directory.observed = false;
    this.commit();
  }

  /** A scripted new file at `path`, or the removal of the file there. */
  createOrRemove(path: string): void {
    const slash = path.lastIndexOf("/");
    const directory = this.directoryAt(path.slice(0, slash))!;
    const name = path.slice(slash + 1);
    if (directory.children.has(name)) directory.children.delete(name);
    else directory.children.set(name, this.fileNode(name));
    directory.mtime = directory.ctime = this.stamp();
    directory.observed = false;
    this.commit();
  }

  private commit(): void {
    this.version += 1;
    this.history.push(this.state());
  }

  private touchContent(node: FileNode, bytes: Uint8Array): void {
    if (bytes.byteLength === node.bytes.byteLength) this.beforeChange(node);
    node.bytes = bytes;
    node.mtime = node.ctime = this.stamp();
    node.observed = false;
  }

  private touchDirectory(directory: DirectoryNode): void {
    this.beforeChange(directory);
    directory.mtime = directory.ctime = this.stamp();
    directory.observed = false;
  }

  private directories(): { path: string; node: DirectoryNode }[] {
    const found: { path: string; node: DirectoryNode }[] = [];
    const walk = (path: string, node: DirectoryNode): void => {
      found.push({ path, node });
      for (const [name, child] of node.children) {
        if (child.kind === "directory") walk(`${path}/${name}`, child);
      }
    };
    for (const root of ROOTS) walk(root.realPath, this.directoryAt(root.realPath)!);
    return found;
  }

  private pick<T>(values: readonly T[]): T | undefined {
    return values.length === 0 ? undefined : values[Math.floor(this.next() * values.length)];
  }

  /** Remove every link and every selected-name directory, so invalid folders do not persist. */
  repair(): void {
    let changed = false;
    for (const { node: directory } of this.directories()) {
      for (const [name, node] of [...directory.children]) {
        const selected =
          isSelectedSavedProjectSourcePathV2(name) || isSelectedSavedProjectAssetPathV2(name);
        if (node.kind === "symlink" || (selected && node.kind === "directory")) {
          this.touchDirectory(directory);
          directory.children.delete(name);
          changed = true;
        }
      }
    }
    if (changed) this.commit();
  }

  /** One write, chosen by the schedule. Each is one atomic step of the folder. */
  mutate(): void {
    const directories = this.directories();
    const { path: directoryPath, node: directory } = this.pick(directories)!;
    const files = [...directory.children].filter(([, node]) => node.kind === "file");
    // Weighted: rewrites and atomic saves most often, invalid entries (8, 9) least.
    const weighted = [0, 0, 0, 1, 2, 3, 4, 5, 5, 6, 7, 8, 9, 10, 10][Math.floor(this.next() * 15)]!;
    // A call that may hit the residue keeps the folder valid, so the capture after it reads it.
    const roll = this.allowResidue && (weighted === 8 || weighted === 9) ? 0 : weighted;
    switch (roll) {
      case 0:
      case 1: {
        // Rewrite in place, often at the same size (in or out of the granule).
        const entry = this.pick(files);
        if (entry === undefined) break;
        const [name, node] = entry as [string, FileNode];
        this.touchContent(node, this.content(name, this.next() < 0.6 ? node.bytes : undefined));
        break;
      }
      case 2: {
        // The same bytes again (A to A), or back to an earlier value.
        const entry = this.pick(files);
        if (entry === undefined) break;
        const node = entry[1] as FileNode;
        this.touchContent(node, new Uint8Array(node.bytes));
        break;
      }
      case 3: {
        // Create a selected or unselected file.
        const name = this.pick([...SOURCE_NAMES, "notes.md", "logo.png", "f.ts"])!;
        if (directory.children.has(name)) break;
        this.touchDirectory(directory);
        directory.children.set(name, this.fileNode(name));
        break;
      }
      case 4: {
        const entry = this.pick(files);
        if (entry === undefined) break;
        this.touchDirectory(directory);
        directory.children.delete(entry[0]);
        break;
      }
      case 5: {
        // Atomic save: write a temporary file now, rename it over the target in a later step.
        const pending = this.pendingAtomic.shift();
        if (pending !== undefined) {
          const parent = this.directoryAt(pending.directory);
          const temporary = parent?.children.get(`${pending.name}~`);
          const target = parent?.children.get(pending.name);
          if (parent === undefined || temporary?.kind !== "file") break;
          if (target !== undefined && target.kind !== "file") break;
          this.touchDirectory(parent);
          parent.children.delete(`${pending.name}~`);
          parent.children.set(pending.name, temporary);
          temporary.ctime = this.stamp();
          temporary.observed = false;
          break;
        }
        const entry = this.pick(files);
        if (entry === undefined || entry[0].endsWith("~")) break;
        const [name, node] = entry as [string, FileNode];
        if (directory.children.has(`${name}~`)) break;
        this.touchDirectory(directory);
        directory.children.set(
          `${name}~`,
          this.fileNode(name, this.content(name, this.next() < 0.5 ? node.bytes : undefined)),
        );
        this.pendingAtomic.push({ directory: directoryPath, name });
        break;
      }
      case 6: {
        const entry = this.pick(files);
        if (entry === undefined) break;
        const node = entry[1] as FileNode;
        node.mode = node.mode === 0o100644n ? 0o100600n : 0o100644n;
        node.ctime = this.stamp();
        node.observed = false;
        break;
      }
      case 7: {
        // A directory with a file moves into or out of the tree in one step.
        const name = this.pick(DIRECTORY_NAMES)!;
        const existing = directory.children.get(name);
        if (existing !== undefined && existing.kind !== "directory") break;
        this.touchDirectory(directory);
        if (existing !== undefined) directory.children.delete(name);
        else {
          const moved = this.directoryNode();
          moved.children.set("m.ts", this.fileNode("m.ts"));
          directory.children.set(name, moved);
        }
        break;
      }
      case 8: {
        // A selected file turns into a directory, or back.
        const name = this.pick(SOURCE_NAMES)!;
        const existing = directory.children.get(name);
        if (existing?.kind === "directory" && existing.children.size > 0) break;
        this.touchDirectory(directory);
        directory.children.set(
          name,
          existing?.kind === "directory" ? this.fileNode(name) : this.directoryNode(),
        );
        break;
      }
      case 9: {
        const name = this.pick(["link", "link.ts"])!;
        this.touchDirectory(directory);
        if (directory.children.has(name)) directory.children.delete(name);
        else {
          const stamp = this.stamp();
          directory.children.set(name, {
            kind: "symlink",
            ino: this.nextIno++,
            mode: 0o120777n,
            mtime: stamp,
            ctime: stamp,
            observed: false,
          });
        }
        break;
      }
      default: {
        // Rename a file within its directory.
        const entry = this.pick(files);
        const name = this.pick([...SOURCE_NAMES, "notes.md", "f.ts"])!;
        if (entry === undefined || entry[0].includes(".png") || directory.children.has(name)) break;
        this.touchDirectory(directory);
        directory.children.delete(entry[0]);
        directory.children.set(name, entry[1]);
        entry[1].ctime = this.stamp();
        entry[1].observed = false;
      }
    }
    this.commit();
  }
}

class ModelLease implements WorkspaceLease {
  readonly attachmentId = "attachment-model";
  readonly bindingIncarnation = 1;
  readonly roots = ROOTS;
  readonly token = "token:model";
  private generation = 0;
  nextGeneration(): number {
    this.generation += 1;
    return this.generation;
  }
  async release(): Promise<void> {}
}

const revisionContent = (revision: SavedWorkspaceRevisionV2): string =>
  contentKey([
    ...revision.sources.map((source): [string, Uint8Array] => [source.canonicalPath, source.bytes]),
    ...revision.assets.map((asset): [string, Uint8Array] => [asset.path, asset.bytes]),
  ]);

const revisionOf = (
  outcome: NativeWorkspaceCaptureAttemptV2["outcome"],
): SavedWorkspaceRevisionV2 | undefined =>
  outcome.kind === "captured"
    ? outcome.revision
    : outcome.kind === "observation-gap"
      ? outcome.current
      : undefined;

interface Captured {
  readonly revision: SavedWorkspaceRevisionV2;
  readonly content: string;
  readonly startVersion: number;
}

async function runSeed(seed: number, model: { readonly fs: ModelFs }): Promise<void> {
  const next = random(seed);
  const fs = model.fs;
  const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
    lease: new ModelLease(),
    fs,
  });
  const context = (label: string) => `seed ${seed}: ${label}`;
  const captured: Captured[] = [];
  const calls = 4 + Math.floor(next() * 6);
  for (let call = 0; call < calls; call += 1) {
    // Between calls: time passes and writes land before the next call starts.
    const gap = next();
    fs.advance(
      gap < 0.25 ? 0n : gap < 0.45 ? 1_000_000n : gap < 0.65 ? 1_500_000_000n : 5_000_000_000n,
    );
    fs.writeProbability = 0;
    fs.residueHit = false;
    // A residue write here is the next call's to see: that call starts at once.
    fs.allowResidue = next() < 0.5 && fs.state().valid;
    for (let index = Math.floor(next() * 3); index > 0; index -= 1) fs.mutate();
    if (next() < 0.7) fs.repair();
    const intensity = next();
    fs.writeProbability =
      intensity < 0.3 ? 0 : intensity < 0.5 ? 0.01 : intensity < 0.75 ? 0.05 : 0.2;
    // After a residue write the folder stays valid, so the capture after it reads every file.
    fs.allowResidue = fs.state().valid && (fs.residueHit || next() < 0.5);
    const startVersion = fs.version;
    const verifying = captured.length > 0 && next() < 0.4;
    const attempt = verifying
      ? undefined
      : await snapshotter.captureSavedRevision(new AbortController().signal);
    const expected = verifying ? captured[Math.floor(next() * captured.length)]! : undefined;
    const verification =
      expected === undefined
        ? undefined
        : await snapshotter.verifyCurrent(expected.revision, new AbortController().signal);
    fs.writeProbability = 0;
    fs.allowResidue = false;
    const states = fs.statesSince(startVersion);
    const outcome = attempt?.outcome ?? verification!.outcome;
    expect(outcome.kind, context(`call ${call}`)).not.toBe("held");
    if (fs.residueHit) {
      // The residue: this call may miss the write. The hint's capture starts at once and sees it.
      const prompt = (await snapshotter.captureSavedRevision(new AbortController().signal)).outcome;
      fs.promptSteps = false;
      const state = fs.state();
      const revision = revisionOf(prompt);
      expect(
        revision === undefined ? prompt.kind : revisionContent(revision),
        context(`prompt capture after the residue in call ${call}`),
      ).toBe(state.valid ? state.content : "transient-failure");
    }
    if (attempt !== undefined) {
      const revision = revisionOf(attempt.outcome);
      if (revision !== undefined) {
        const content = revisionContent(revision);
        expect(
          states.some((state) => state.valid && state.content === content),
          context(`capture ${call} returned content the folder never held during the call`),
        ).toBe(true);
        captured.push({ revision, content, startVersion });
      } else if (outcome.kind === "transient-failure" && outcome.reason === "file-io") {
        expect(
          states.some((state) => !state.valid),
          context(`capture ${call} held file-io over a valid folder`),
        ).toBe(true);
      } else {
        expect(outcome, context(`capture ${call}`)).toEqual({
          kind: "transient-failure",
          reason: "unstable-snapshot",
        });
        expect(states.length, context(`capture ${call} unstable without writes`)).toBeGreaterThan(
          1,
        );
      }
      if (states.length === 1) {
        expect(outcome.kind, context(`quiet capture ${call}`)).toBe(
          states[0]!.valid ? "captured" : "transient-failure",
        );
      }
      continue;
    }
    if (outcome.kind === "current") {
      expect(
        states.some((state) => state.valid && state.content === expected!.content),
        context(`verification ${call} reported current for content absent during the call`),
      ).toBe(true);
    } else if (outcome.kind === "changed") {
      expect(
        fs.version,
        context(`verification ${call} reported changed for an unchanged folder`),
      ).toBeGreaterThan(expected!.startVersion);
    } else {
      expect(outcome.kind, context(`verification ${call}`)).toBe("transient-failure");
      if (outcome.kind === "transient-failure" && outcome.reason === "file-io") {
        expect(states.some((state) => !state.valid)).toBe(true);
      } else expect(states.length).toBeGreaterThan(1);
    }
    if (fs.version === expected!.startVersion) {
      expect(outcome.kind, context(`verification ${call} of an unchanged folder`)).toBe("current");
    }
  }

  // Writes stop: the warm snapshotter equals a fresh one that reads every file.
  fs.writeProbability = 0;
  for (const advance of [0n, 2_500_000_000n]) {
    fs.advance(advance);
    const warm = (await snapshotter.captureSavedRevision(new AbortController().signal)).outcome;
    const fresh = (
      await createPortableSavedWorkspaceSnapshotterV2WithFs({
        lease: new ModelLease(),
        fs,
      }).captureSavedRevision(new AbortController().signal)
    ).outcome;
    expect(warm.kind, context("quiet warm capture")).toBe(fresh.kind);
    const warmRevision = revisionOf(warm);
    const freshRevision = revisionOf(fresh);
    if (warmRevision === undefined || freshRevision === undefined) {
      expect(warm, context("quiet warm capture")).toEqual(fresh);
      expect(fs.state().valid).toBe(false);
      continue;
    }
    expect(revisionContent(warmRevision), context("quiet warm capture")).toBe(
      revisionContent(freshRevision),
    );
    expect(warmRevision.ref.contentId).toBe(freshRevision.ref.contentId);
    expect(revisionContent(warmRevision)).toBe(fs.state().content);
    const verified = await snapshotter.verifyCurrent(warmRevision, new AbortController().signal);
    expect(verified.outcome, context("quiet verification")).toEqual({ kind: "current" });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("portable workspace snapshotter against a folder model", () => {
  test.each([
    ["1 ms", 1_000_000n, 0],
    ["2 s", 2_000_000_000n, SEEDS / 2],
  ] as const)(
    "every result is a folder state of its call, and a quiet warm capture equals a fresh one (granule %s)",
    async (_label, granuleNs, firstSeed) => {
      for (let seed = firstSeed + 1; seed <= firstSeed + SEEDS / 2; seed += 1) {
        const fs = new ModelFs(random(seed * 7919), granuleNs);
        vi.spyOn(Date, "now").mockImplementation(() => Number(fs.clockNs / 1_000_000n));
        await runSeed(seed, { fs });
        vi.restoreAllMocks();
      }
    },
  );
});

describe("portable workspace snapshotter on scheduled writes", () => {
  const A = "/w/src/a.ts";
  const D = "/w/src/lib/d.ts";
  const SECONDS_3 = 3_000_000_000n;

  /**
   * A folder of `src/a.ts`, read first, and `src/lib/d.ts`, read last, all in one 1 ms granule.
   * Filesystem calls take no time, so every write lands in the granule unless a step moves it.
   */
  const scheduled = (granuleNs = 1_000_000n) => {
    const fs = new ModelFs(random(1), granuleNs, ["src/a.ts", "src/lib/d.ts"]);
    fs.fixedStepNs = 0n;
    vi.spyOn(Date, "now").mockImplementation(() => Number(fs.clockNs / 1_000_000n));
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease: new ModelLease(),
      fs,
    });
    /** A capture whose content the folder held during it. */
    const capture = async (label: string): Promise<string> => {
      const start = fs.version;
      const { outcome } = await snapshotter.captureSavedRevision(new AbortController().signal);
      expect(outcome.kind, label).toBe("captured");
      const content = revisionContent(revisionOf(outcome)!);
      expect(
        fs.statesSince(start).some((state) => state.content === content),
        `${label} returned content the folder never held during it`,
      ).toBe(true);
      return content;
    };
    const triggers: { pass: number; operation: Operation; path: string; write?: () => void }[] = [];
    let passes = 0;
    fs.hook = (seen, seenPath) => {
      if (seen === "lstat" && seenPath === "/w/src") passes += 1;
      for (const trigger of triggers) {
        if (trigger.pass !== passes || trigger.operation !== seen || trigger.path !== seenPath)
          continue;
        const write = trigger.write;
        trigger.write = undefined;
        write?.();
      }
    };
    /** Runs `write` once, at `operation` on `path` in the given pass (1-based) of the next calls. */
    const at = (pass: number, operation: Operation, path: string, write: () => void) => {
      triggers.push({ pass: passes + pass, operation, path, write });
    };
    return { fs, capture, at };
  };

  test("a same-size write between a file's two reads, then a later row's change, retries", async () => {
    // The second pass must read the recent file again: its first-pass bytes and the later row's
    // new bytes were never on disk together.
    const { fs, capture, at } = scheduled();
    at(1, "readDirectory", "/w/src/lib", () => {
      fs.write(A, "same");
      fs.write(D, "other");
    });
    expect(await capture("capture")).toBe(fs.state().content);
  });

  test("a same-size write before a row's second read, after an earlier row changed, retries", async () => {
    // The passes must compare bytes: the second pass holds the earlier row's old bytes and the
    // later row's new ones, which were never on disk together.
    const { fs, capture, at } = scheduled();
    at(2, "readFile", D, () => {
      fs.write(A, "other");
      fs.write(D, "same");
    });
    expect(await capture("capture")).toBe(fs.state().content);
  });

  test("a same-size write in the granule after a capture is the next capture's inside the window", async () => {
    const { fs, capture } = scheduled();
    await capture("first capture");
    fs.write(A, "same");
    expect(await capture("next capture")).toBe(fs.state().content);
  });

  test("a same-size write in a 2 s granule after a capture read it is seen after the window", async () => {
    // The capture reads `a.ts` 1.0 s into its granule; the write at 1.9 s keeps its fingerprint.
    // The capture at 2.1 s starts more than 2 s after the granule but less than 2 s after the read.
    const { fs, capture } = scheduled(2_000_000_000n);
    fs.advance(1_000_000_000n);
    await capture("first capture");
    fs.advance(900_000_000n);
    fs.write(A, "same");
    fs.advance(200_000_000n);
    expect(await capture("next capture")).toBe(fs.state().content);
  });

  test("a same-size write in a 1 ms granule after a capture read it is seen 2.1 s later", async () => {
    const { fs, capture } = scheduled();
    await capture("first capture");
    fs.write(A, "same");
    fs.advance(2_100_000_000n);
    expect(await capture("next capture")).toBe(fs.state().content);
  });

  test("a utimes-style write that moves only ctime is seen after the window", async () => {
    const { fs, capture } = scheduled();
    await capture("first capture");
    fs.advance(SECONDS_3);
    fs.write(A, "same", true);
    fs.advance(SECONDS_3);
    expect(await capture("next capture")).toBe(fs.state().content);
  });

  test("a second utimes-style write in its ctime granule is seen while ctime is recent", async () => {
    // The old mtime alone would allow reuse; the recent ctime must not.
    const { fs, capture } = scheduled();
    fs.advance(SECONDS_3);
    fs.write(A, "same", true);
    await capture("first capture");
    fs.write(A, "same", true);
    expect(await capture("next capture")).toBe(fs.state().content);
  });

  test("a size change in the granule after a capture is seen after the window", async () => {
    const { fs, capture } = scheduled();
    await capture("first capture");
    fs.write(A, "other");
    fs.advance(SECONDS_3);
    expect(await capture("next capture")).toBe(fs.state().content);
  });

  test("an atomic save of the same size in the granule is seen after the window", async () => {
    const { fs, capture } = scheduled();
    await capture("first capture");
    fs.atomicSave(A);
    fs.advance(SECONDS_3);
    expect(await capture("next capture")).toBe(fs.state().content);
  });

  test("a file present only between a directory's two listings changes the directory's row", async () => {
    // `x.ts` appears after `lib`'s first listing and goes before its second, while `d.ts` changes
    // before its first stat and `a.ts` after its second: both passes hold `a.ts`'s old bytes and
    // `d.ts`'s new ones without `x.ts`, which were never on disk together. Only `lib`'s own
    // fingerprint, taken a granule earlier, tells the passes apart.
    const { fs, capture, at } = scheduled();
    const X = "/w/src/lib/x.ts";
    at(1, "lstat", D, () => {
      fs.advance(1_000_000n);
      fs.createOrRemove(X);
      fs.write(D, "other");
    });
    at(2, "readDirectory", "/w/src/lib", () => {
      fs.write(A, "other");
      fs.createOrRemove(X);
    });
    expect(await capture("capture")).toBe(fs.state().content);
  });
});
