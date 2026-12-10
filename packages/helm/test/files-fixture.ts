// A fake list and read port for the Files store and tree view: the accepted source as path to text,
// listed in path order and read in line ranges as `source_list` and `source_read` answer, and the
// project assets as path to type and bytes, as the asset routes answer.

import type {
  ListSourceResultV1,
  ListSourceRowV1,
  ReadSourceResultV1,
  ReadSourceSelectionV1,
} from "@karst/authoring-surface/agent-protocol-patch";
import { flush } from "solid-js";

import type { FilesSourcePort, FilesSourceRefusal } from "../src/panel/file-store";
import type { ApplicationSourceAssetsReplyV1 } from "../src/projection-protocol";

const HEAD = { sessionId: "s", walEpoch: 1, seq: 1 } as never;
const NO_DIAGNOSTICS = { items: [], omittedCount: 0 };

function refused(code: string, message: string, params: object): ReadSourceResultV1 {
  return {
    protocolRevision: 2,
    outcome: "refused",
    acceptedHead: HEAD,
    diagnostics: {
      items: [{ code, fault: "user", message, repair: { id: "repair", params } }],
      omittedCount: 0,
    } as never,
  };
}

export class FakeSource implements FilesSourcePort {
  public files = new Map<string, string>();
  public assetFiles = new Map<string, { mimeType: string; bytes: Uint8Array }>();
  public readonly asked: { list: string[]; read: ReadSourceSelectionV1[]; asset: string[] } = {
    list: [],
    read: [],
    asset: [],
  };
  /** While set, replies wait in `held` until released, in any order. */
  public hold = false;
  public readonly held: (() => void)[] = [];
  /** A read whose text is longer is refused as too large. */
  public maxReadChars = Number.POSITIVE_INFINITY;
  private version = 0;

  public constructor(
    files: Record<string, string>,
    assets: Record<string, { mimeType: string; bytes: Uint8Array }> = {},
  ) {
    this.set(files, assets);
  }

  /** Replaces the source and assets; every hash moves, as a new accepted basis would show. */
  public set(
    files: Record<string, string>,
    assets: Record<string, { mimeType: string; bytes: Uint8Array }> = {},
  ): void {
    this.files = new Map(Object.entries(files));
    this.assetFiles = new Map(Object.entries(assets));
    this.version += 1;
  }

  /** Answers at once, held or not: the held replies stay the source tools'. */
  public assets(): Promise<ApplicationSourceAssetsReplyV1> {
    return Promise.resolve<ApplicationSourceAssetsReplyV1>({
      revision: 1,
      outcome: "assets",
      assets: [...this.assetFiles.keys()].sort().map((path) => ({
        path,
        byteLength: this.assetFiles.get(path)!.bytes.byteLength,
        mimeType: this.assetFiles.get(path)!.mimeType,
        contentId: `pa1_b3:${path}:${String(this.version)}`,
      })),
    });
  }

  public asset(path: string): Promise<Blob | FilesSourceRefusal> {
    this.asked.asset.push(path);
    const found = this.assetFiles.get(path);
    if (found === undefined)
      return this.reply(
        refused("KST_SOURCE_PATH_CONFLICT", "no asset", { path, reason: "missing-source" }),
      ) as Promise<FilesSourceRefusal>;
    return this.reply(new Blob([Uint8Array.from(found.bytes)], { type: found.mimeType }));
  }

  /** Releases the held reply at `at` (in call order) and settles. */
  public async release(at: number): Promise<void> {
    const [reply] = this.held.splice(at, 1);
    reply!();
    await settle();
  }

  private hash(path: string): `b3:${string}` {
    return `b3:${path}:${String(this.files.get(path)!.length)}:${String(this.version)}`;
  }

  /** The reply, worked out now, sent now or when released. */
  private reply<T>(value: T): Promise<T> {
    if (!this.hold) return Promise.resolve(value);
    return new Promise((resolve) => this.held.push(() => resolve(value)));
  }

  public list(request: { cursor?: string; limit?: number }): Promise<ListSourceResultV1> {
    this.asked.list.push(request.cursor ?? "");
    const paths = [...this.files.keys()].sort();
    const first = Number(request.cursor ?? 0);
    const last = Math.min(paths.length, first + (request.limit ?? 100));
    const files: ListSourceRowV1[] = paths.slice(first, last).map((path) => ({
      path,
      utf8Bytes: this.files.get(path)!.length,
      logicalLines: this.files.get(path)!.split("\n").length - 1,
      contentHash: this.hash(path),
    }));
    return this.reply<ListSourceResultV1>({
      protocolRevision: 2,
      outcome: "listed",
      acceptedHead: HEAD,
      files,
      diagnostics: NO_DIAGNOSTICS,
      nextCursor: last < paths.length ? String(last) : null,
    });
  }

  public read(request: ReadSourceSelectionV1): Promise<ReadSourceResultV1> {
    this.asked.read.push(request);
    const text = this.files.get(request.path);
    if (text === undefined) {
      return this.reply(
        refused("KST_SOURCE_PATH_CONFLICT", "source path is unsupported or unavailable", {
          path: request.path,
          reason: "missing-source",
        }),
      );
    }
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const startLine = request.startLine ?? 1;
    const last = Math.min(lines.length, startLine - 1 + (request.lineCount ?? 200));
    const range = lines.slice(startLine - 1, last).join("");
    if (range.length > this.maxReadChars) {
      return this.reply(
        refused(
          "KST_SOURCE_READ_TOO_LARGE",
          "source read is too large; narrow the requested ranges",
          {},
        ),
      );
    }
    return this.reply<ReadSourceResultV1>({
      protocolRevision: 2,
      outcome: "read",
      acceptedHead: HEAD,
      rows: [
        {
          path: request.path,
          startLine,
          endLine: startLine - 1 >= lines.length ? startLine - 1 : last,
          endOfFile: last >= lines.length,
          text: range,
          contentHash: this.hash(request.path),
        },
      ],
      diagnostics: NO_DIAGNOSTICS,
      nextCursor: null,
    });
  }
}

/** Lets pending replies land and Solid flush. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}
