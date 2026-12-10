import { toWireError } from "../../shared/wire/error";
import { decodeFrame } from "../../shared/wire/frame";
import { primaryParts } from "../../shared/wire/pack";
import { KIND_FS } from "../../shared/wire/kinds";
import { encodeReply, type DispatchResult } from "../../shared/wire/router";
import type { VfsCall, VfsRequest } from "../../shared/wire/fs";
import type { WireReply } from "../../shared/wire/message";
import { parseOpenFlags } from "../../shared/vfs/flags";
import type { MountTable } from "./mounts";
import type { Facade } from "./facade";
import type { HandleRegistry } from "./handles";

/**
 * Ops whose answer depends on a file's current contents, size or mtime, addressed by path.
 *
 * `open` is in the set because it stats the file to seed the new handle's size, and a second fd
 * onto a file with a dirty first fd would otherwise start from the stale length. `readdir` is not:
 * its path is a directory, and no handle is ever open on one.
 */
const READS_THROUGH_PATH: ReadonlySet<string> = new Set([
  "stat",
  "lstat",
  "access",
  "exists",
  "readFile",
  "copyFile",
  "rename",
  "cp",
  "open",
]);
import * as ops from "./ops";

export interface DispatchDeps {
  fs: Facade;
  table: MountTable;
  /** Open files. Lives here rather than in the worker; see ./handles.ts. */
  handles: HandleRegistry;
  sid: string;
  proto: number;
  /** A call that may have changed what a path is, by {@link treeChange}'s path (Karst patch). */
  treeChanged(path: string | null): void;
  /** The stream for `fs.openRead`. */
  openRead(
    path: string,
    range: { start: number; end?: number },
  ): Promise<{ stream: ReadableStream<Uint8Array>; size?: number }>;
}

/**
 * The result of one op: a value for the header, any bytes for the payload, and any handle
 * that has to be transferred rather than encoded.
 *
 * `transfer` is only ever `fs.openRead`'s stream. It is what makes that op async-only.
 */
type Answer = {
  value: unknown;
  parts?: Uint8Array[];
  transfer?: Transferable[];
};

export async function handleFrame(
  deps: DispatchDeps,
  frame: ArrayBuffer | Uint8Array,
): Promise<DispatchResult> {
  let request: VfsRequest;
  let parts: Uint8Array[];
  try {
    const decoded = decodeFrame<VfsRequest>(frame);
    request = decoded.header;
    // Sideband bytes are not this call's. `fdWritev` writes every part it is given, so
    // letting a piggybacked stdout chunk through here would write it into the file.
    parts = primaryParts(decoded.header, decoded.parts);
  } catch (err) {
    // A frame we cannot even parse has no seq to echo. Answer with one anyway so the
    // worker gets a node-shaped error rather than a decode failure of its own.
    return {
      frame: reply({
        seq: 0,
        result: { ok: false, error: toWireError(err, "read") },
      }),
    };
  }

  const seq = request.seq;

  let answer: Answer;
  try {
    answer = await performCounted(deps, request.call, parts);
  } catch (err) {
    const error = toWireError(err, ctxOf(request.call)?.syscall);
    return { frame: reply({ seq, result: { ok: false, error } }) };
  }

  const ok = reply({ seq, result: { ok: true, value: answer.value } }, answer.parts);
  return { frame: ok, transfer: answer.transfer };
}

function ctxOf(call: VfsCall): { syscall: string; reportPath: string } | undefined {
  return "ctx" in call ? call.ctx : undefined;
}

function reply(body: WireReply, parts?: Uint8Array[]): Uint8Array {
  return encodeReply(KIND_FS, body, parts);
}

/**
 * `perform`, counting a call that may have changed what a path is before its reply is built, and
 * also when it fails part way (Karst patch). The workers' resolvers answer `node_modules` probes
 * from listings while the count stands (guest/module/resolve.ts).
 */
async function performCounted(
  deps: DispatchDeps,
  call: VfsCall,
  parts: Uint8Array[],
): Promise<Answer> {
  try {
    return await perform(deps, call, parts);
  } finally {
    const path = treeChange(call);
    if (path !== undefined) deps.treeChanged(path);
  }
}

/**
 * The path whose place decides whether `call` counts as a change (inside a `node_modules`), null
 * when it counts wherever it lands, undefined when it never does. Removing, moving or copying a
 * tree can carry a `node_modules` below the path named, and a link can bring one into reach from
 * anywhere. Reads, content and metadata changes leave every path's kind alone.
 */
function treeChange(call: VfsCall): string | null | undefined {
  switch (call.op) {
    case "rename":
    case "cp":
    case "rmrf":
    case "symlink":
      return null;
    case "rm":
      return call.recursive ? null : call.path;
    case "writeFile":
    case "append":
    case "mkdir":
      return call.path;
    case "open":
      try {
        return parseOpenFlags(call.flags).create ? call.path : undefined;
      } catch {
        return call.path;
      }
    case "mkdtemp":
      return call.prefix;
    case "copyFile":
      return call.to;
    case "probe":
    case "stat":
    case "lstat":
    case "readlink":
    case "realpath":
    case "access":
    case "exists":
    case "statfs":
    case "readdir":
    case "readFile":
    case "chmod":
    case "utimes":
    case "fs.openRead":
    case "close":
    case "fdRead":
    case "fdReadv":
    case "fdWrite":
    case "fdWritev":
    case "fdReadFile":
    case "fdStat":
    case "fdTruncate":
    case "fdSync":
    case "fdUtimes":
      return undefined;
  }
  // Exhaustive over VfsCall: a new op has to say whether it counts.
  const never: never = call;
  return never;
}

/** No bytes, just a value. */
const v = (value: unknown): Answer => ({ value });
/** Bytes in the payload; the header's value is null. */
const b = (bytes: Uint8Array): Answer => ({ value: null, parts: [bytes] });

async function perform(deps: DispatchDeps, call: VfsCall, parts: Uint8Array[]): Promise<Answer> {
  const { fs } = deps;

  // An open fd buffers its writes host-side (see HandleRegistry#flushPath). Anything that then
  // reads the same file *by path* has to see them, so those ops flush first. Listed explicitly
  // rather than inferred from "has a path" because the write-side ops must NOT appear here: a
  // path-level `writeFile` racing a dirty fd is last-writer-wins either way, and flushing first
  // would just make the fd's stale buffer the winner.
  if (READS_THROUGH_PATH.has(call.op)) {
    const target =
      (call as { path?: string; from?: string }).path ?? (call as { from?: string }).from;
    if (typeof target === "string") await deps.handles.flushPath(target);
  }

  switch (call.op) {
    case "probe":
      return v({ proto: deps.proto, sid: deps.sid });

    case "stat":
      return v(await fs.stat(call.ctx, call.path));
    case "lstat":
      return v(await fs.lstat(call.ctx, call.path));
    case "readlink":
      return v(await fs.readlink(call.ctx, call.path));
    case "realpath":
      return v(await fs.realpath(call.ctx, call.path));
    case "symlink":
      await fs.symlink(call.ctx, call.path, call.target);
      return v(null);
    case "access":
      return v((await fs.stat(call.ctx, call.path), null));
    case "exists":
      return v(await ops.exists(fs, call.ctx, call.path));
    case "statfs":
      return v(await fs.statfs(call.ctx, call.path));
    case "readdir":
      return v(await fs.readdir(call.ctx, call.path, call.opts));
    case "readFile":
      return b(await fs.readFile(call.ctx, call.path));
    case "writeFile":
      await fs.writeFile(call.ctx, call.path, payload(parts), call.mode);
      return v(null);
    case "append":
      await fs.append(call.ctx, call.path, payload(parts), call.mode);
      return v(null);
    case "mkdir":
      return v(await fs.mkdir(call.ctx, call.path, { recursive: call.recursive, mode: call.mode }));
    case "chmod":
      await fs.chmod(call.ctx, call.path, call.mode);
      return v(null);
    case "rm":
      await fs.rm(call.ctx, call.path, {
        recursive: call.recursive,
        force: call.force,
      });
      return v(null);
    case "rmrf":
      await ops.rmrf(fs, call.ctx, call.path, call.force);
      return v(null);
    case "rename":
      await fs.rename(call.ctx, call.from, call.to);
      return v(null);
    case "copyFile":
      await fs.copyFile(call.ctx, call.from, call.to, {
        overwrite: call.overwrite,
      });
      return v(null);
    case "utimes":
      return v(await ops.utimes(fs, call.ctx, call.path, call.atimeMs, call.mtimeMs));
    case "mkdtemp":
      return v(await ops.mkdtemp(fs, call.ctx, call.prefix));
    case "cp":
      await ops.cp(fs, call.ctx, call.from, call.to, {
        recursive: call.recursive,
        force: call.force,
        errorOnExist: call.errorOnExist,
        dereference: call.dereference,
        verbatimSymlinks: call.verbatimSymlinks,
        preserveTimestamps: call.preserveTimestamps,
      });
      return v(null);

    // ------------------------------------------------------------ the fd family
    case "open": {
      // The read strategy is fixed for the fd's lifetime from the mount's capability,
      // which is why this is resolved here rather than guessed by the handle.
      const { fd } = await deps.handles.open(
        call.path,
        parseOpenFlags(call.flags),
        (path) => !!deps.table.resolve(path).mount.provider.readRange,
        // Whose fd this is. One `NodeVfs` may back several workers, and `closeSession`
        // has to be able to drop this one's descriptors without touching theirs.
        deps.sid,
        call.mode,
      );
      return v({ fd });
    }
    case "close":
      await deps.handles.close(call.fd);
      return v(null);
    case "fdRead":
      return b(await deps.handles.get(call.fd, "read").read(call.length, call.position));
    case "fdReadv": {
      const chunks = await deps.handles.get(call.fd, "readv").readv(call.lengths, call.position);
      return { value: null, parts: chunks };
    }
    case "fdWrite":
      return v(await deps.handles.get(call.fd, "write").write(payload(parts), call.position));
    case "fdWritev":
      return v(await deps.handles.get(call.fd, "writev").writev(parts, call.position));
    case "fdReadFile":
      return b(await deps.handles.get(call.fd, "read").readFile());
    case "fdStat":
      return v(await deps.handles.get(call.fd, "fstat").stat());
    case "fdTruncate":
      await deps.handles.get(call.fd, "ftruncate").truncate(call.length);
      return v(null);
    case "fdSync":
      await deps.handles.get(call.fd, "fsync").sync();
      return v(null);
    case "fdUtimes":
      return v(await deps.handles.get(call.fd, "futimes").utimes(call.atimeMs, call.mtimeMs));
    case "fs.openRead": {
      // The stream is the answer, and it is transferred rather than encoded — see the
      // note on `Answer.transfer`. `size` is whatever the host already knew, so a
      // consumer that wants a length does not have to stat separately.
      const opened = await deps.openRead(call.path, {
        start: call.start ?? 0,
        end: call.end,
      });
      return {
        value: { size: opened.size },
        transfer: [opened.stream as unknown as Transferable],
      };
    }
  }
  // Exhaustive over VfsCall; a new op that forgets a branch fails to compile.
  const never: never = call;
  throw new Error(`unknown vfs op: ${JSON.stringify(never)}`);
}

function payload(parts: Uint8Array[]): Uint8Array {
  return parts[0] ?? new Uint8Array(0);
}
