// The mount table: which backend serves which subtree.
//
// Deliberately flat — one provider per root, longest matching prefix wins. Layering two
// backends over the same subtree is a *provider* concern (as node-modules.js does), not a
// table concern, which keeps the lookup trivially correct and the layering independently
// testable.
//
// A leaf module: it knows nothing about any concrete provider, so providers can depend
// on the table's types without the table depending on them.
//
// One table per session, not one per page. Each `NodeGuest` has had its own `/tmp`, its
// own overlay and its own memory mounts for as long as those have existed — a single
// shared namespace would silently start sharing all three, which is wrong for injected
// modules and for a consumer that mounts a project per worker and treats each as a
// private replica.

import { checkRoot, dirname, toLocal, under } from "../../shared/vfs/path";
import type { VfsProvider } from "../../shared/vfs/provider";

export interface Mount {
  /** Absolute, normalized, no trailing slash — except "/" itself. */
  readonly root: string;
  readonly provider: VfsProvider;
  /** Rejects every mutation with EROFS. */
  readonly readOnly: boolean;
  /** Stands in as the mtime of a synthesized mount-point directory entry. */
  readonly createdMs: number;
}

export interface Resolved {
  readonly mount: Mount;
  /** Mount-relative. The mount point itself is "/". */
  readonly local: string;
  /** The absolute path the caller asked about, for error reporting. */
  readonly full: string;
}

export class MountTable {
  /**
   * Sorted by root length descending, so the first match is the longest one. A linear
   * scan over a handful of mounts beats any cleverer structure.
   */
  #mounts: Mount[] = [];

  mount(root: string, provider: VfsProvider, opts: { readOnly?: boolean } = {}): Mount {
    const checked = checkRoot(root);
    if (this.#mounts.some((m) => m.root === checked)) {
      throw new Error(`already mounted: ${checked}`);
    }
    const entry: Mount = {
      root: checked,
      provider,
      readOnly: !!opts.readOnly,
      createdMs: Date.now(),
    };
    this.#mounts.push(entry);
    this.#mounts.sort((a, b) => b.root.length - a.root.length);
    return entry;
  }

  resolve(path: string): Resolved {
    for (const mount of this.#mounts) {
      if (under(mount.root, path)) {
        return { mount, local: toLocal(mount.root, path), full: path };
      }
    }
    // Unreachable in practice: "/" is mounted at construction and matches everything.
    throw new Error(`no mount serves ${path}`);
  }

  /** Mounts rooted *directly* beneath `dir` — the ones a listing of `dir` must show. */
  childMounts(dir: string): Mount[] {
    return this.#mounts.filter((m) => m.root !== "/" && dirname(m.root) === dir);
  }

  /** Mounts rooted strictly below `dir`, at any depth — for a recursive listing. */
  mountsUnder(dir: string): Mount[] {
    return this.#mounts.filter((m) => m.root !== dir && under(dir, m.root));
  }
}
