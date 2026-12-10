import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  fsRequestPath,
  imageFileServer,
  imagePackKey,
  imageRequestPath,
  IMAGE_RETIRED_CONFIRM_MS,
  retiredImageReporter,
  THREAD_KEY,
} from "../../web/image-files.js";
import { IMAGE_RELOAD_DELAYS_MS } from "../../web/page-launch.js";
import {
  loadRuntimeImage,
  parseImagePack,
  runtimeImageBase,
  servedPacks,
} from "../../web/runtime-image.js";

import { existingImage } from "../scripts/existing-image.mjs";

const VERSION = "a".repeat(64);
const decompress = (bytes: Uint8Array) => new Uint8Array(zstdDecompressSync(bytes));
type Pack = {
  path: string;
  size: number;
  encoding: "zstd";
  rawSize: number;
  late?: "agent" | "pglite" | "host" | "export";
};

function fixture(
  contents = new Map([
    ["karst/dist/bin.js", Buffer.from("bin")],
    ["starter/package.json", Buffer.from("starter")],
  ]),
  perPack = 1,
) {
  const unique = new Map<string, { paths: string[]; bytes: Buffer }>();
  for (const [path, bytes] of contents) {
    const key = bytes.toString("hex");
    const entry = unique.get(key) ?? { paths: [], bytes };
    entry.paths.push(path);
    unique.set(key, entry);
  }
  const entries = [...unique.values()];
  const served = new Map<string, Buffer>();
  const packs: Pack[] = [];
  for (let start = 0; start < entries.length; start += perPack) {
    const group = entries.slice(start, start + perPack);
    let offset = 0;
    const directory = Buffer.from(
      JSON.stringify(
        group.map(({ paths, bytes }) => {
          const entry = { paths, offset, size: bytes.length };
          offset += bytes.length;
          return entry;
        }),
      ),
    );
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32LE(directory.length);
    const raw = Buffer.concat([prefix, directory, ...group.map((entry) => entry.bytes)]);
    const bytes = zstdCompressSync(raw);
    const path = `packs/${packs.length}.pack`;
    served.set(path, bytes);
    packs.push({ path, size: bytes.length, encoding: "zstd", rawSize: raw.length });
  }
  const boot = { version: VERSION, authority: { profile: "browser-runtime" }, packs };
  const reads: string[] = [];
  return {
    boot,
    contents,
    served,
    reads,
    bytes: () => Buffer.from(JSON.stringify(boot)),
    read: async (path: string) => {
      reads.push(path);
      return served.get(path)!;
    },
  };
}

describe("runtime image loading", () => {
  it("loads one boot config and mounts every shared path using views of pack bytes", async () => {
    const shared = Buffer.from("shared");
    const input = fixture(
      new Map([
        ["starter/a.js", shared],
        ["karst/a.js", shared],
        ["karst/bin.js", Buffer.from("bin")],
      ]),
      2,
    );
    let raw!: Uint8Array;
    const image = await loadRuntimeImage(input.bytes(), VERSION, async (pack: Pack) => {
      raw = decompress(await input.read(pack.path));
      return raw;
    });
    expect(image.version).toBe(VERSION);
    expect(image.boot).toEqual(input.boot);
    expect(image.bootBytes).toEqual(input.bytes());
    expect(input.reads).toEqual([input.boot.packs[0]!.path]);
    for (const [path, bytes] of input.contents)
      expect(Buffer.from(image.files.get(path)!)).toEqual(bytes);
    expect(image.files.get("starter/a.js")).toBe(image.files.get("karst/a.js"));
    expect(image.files.get("starter/a.js")!.buffer).toBe(raw.buffer);
    expect((await image.filesForPack(input.boot.packs[0]!)).get("starter/a.js")).toBe(
      image.files.get("starter/a.js"),
    );
    expect(input.reads).toHaveLength(1);
  });

  it("defers late packs and reuses the same read when they are requested", async () => {
    for (const group of ["agent", "pglite"] as const) {
      const input = fixture();
      const late = input.boot.packs[1]!;
      late.late = group;
      const image = await loadRuntimeImage(
        input.bytes(),
        VERSION,
        servedPacks(input.read, decompress),
      );
      expect(input.reads).toEqual([input.boot.packs[0]!.path]);
      expect(image.files.size).toBe(1);
      expect(await image.filesForPack(late)).toBe(await image.filesForPack(late));
      expect(input.reads).toEqual(input.boot.packs.map((pack) => pack.path));
    }
  });

  it("refuses a wrong version or malformed boot config before fetching packs", async () => {
    for (const change of [
      () => {},
      (input: ReturnType<typeof fixture>) => {
        Object.assign(input.boot.packs[0]!, { encoding: "identity" });
      },
      (input: ReturnType<typeof fixture>) => {
        input.boot.packs[0]!.path = "packs/../outside";
      },
    ]) {
      const input = fixture();
      change(input);
      await expect(
        loadRuntimeImage(
          input.bytes(),
          change.length === 0 ? "b".repeat(64) : VERSION,
          servedPacks(input.read, decompress),
        ),
      ).rejects.toMatchObject({
        code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
        params: { reason: "boot-invalid" },
      });
      expect(input.reads).toEqual([]);
    }
  });

  it("reports missing, resized or undecodable pack responses", async () => {
    const input = fixture();
    for (const read of [
      async () => {
        throw new Error("HTTP 404");
      },
      async () => new Uint8Array(),
      async (path: string) => Buffer.alloc(input.served.get(path)!.length),
    ]) {
      await expect(
        loadRuntimeImage(input.bytes(), VERSION, servedPacks(read, decompress)),
      ).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID" });
    }
  });

  it("accepts a pack the browser already decoded from its zstd content coding", async () => {
    const input = fixture();
    const decoded = async (path: string) => {
      input.reads.push(path);
      return decompress(input.served.get(path)!);
    };
    const image = await loadRuntimeImage(
      input.bytes(),
      VERSION,
      servedPacks(decoded, () => {
        throw new Error("decoded responses are not decompressed again");
      }),
    );
    for (const [path, bytes] of input.contents)
      expect(Buffer.from(image.files.get(path)!)).toEqual(bytes);
    expect(input.reads).toEqual(input.boot.packs.map((pack) => pack.path));
    // A decoded response is checked against the decoded size, a coded one against the stored size.
    for (const read of [
      async (path: string) => decompress(input.served.get(path)!).subarray(1),
      async (path: string) => Buffer.concat([input.served.get(path)!, Buffer.alloc(1)]),
    ]) {
      await expect(
        loadRuntimeImage(input.bytes(), VERSION, servedPacks(read, decompress)),
      ).rejects.toMatchObject({
        code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
        params: { reason: "pack-invalid" },
      });
    }
  });

  it("refuses malformed archive directories and duplicate mounted paths", async () => {
    const input = fixture();
    const pack = input.boot.packs[0]!;
    const raw = decompress(input.served.get(pack.path)!);
    const corrupted = raw.slice();
    new DataView(corrupted.buffer, corrupted.byteOffset, 4).setUint32(0, corrupted.length, true);
    expect(() => parseImagePack(pack, corrupted)).toThrow();
    expect(() => parseImagePack(pack, raw.subarray(1))).toThrow();
    const duplicate = { ...input.boot.packs[0]!, path: "packs/duplicate.pack" };
    input.boot.packs.push(duplicate);
    input.served.set(duplicate.path, input.served.get(pack.path)!);
    await expect(
      loadRuntimeImage(input.bytes(), VERSION, servedPacks(input.read, decompress)),
    ).rejects.toMatchObject({ params: { reason: "pack-invalid" } });
  });

  it("loads archive contents without content hashing", async () => {
    const input = fixture();
    const pack = input.boot.packs[0]!;
    const raw = decompress(input.served.get(pack.path)!);
    raw[raw.length - 1] ^= 1;
    const image = await loadRuntimeImage(input.bytes(), VERSION, async (selected: Pack) =>
      selected.path === pack.path ? raw : decompress(input.served.get(selected.path)!),
    );
    expect(image.files.get("karst/dist/bin.js")![2]).toBe("n".charCodeAt(0) ^ 1);
  });

  it("bounds parallel pack reads to four", async () => {
    const input = fixture(
      new Map(Array.from({ length: 9 }, (_, index) => [`f${index}`, Buffer.from(String(index))])),
    );
    let active = 0;
    let maximum = 0;
    await loadRuntimeImage(input.bytes(), VERSION, async (pack: Pack) => {
      maximum = Math.max(maximum, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return decompress(input.served.get(pack.path)!);
    });
    expect(maximum).toBe(4);
  });
});

describe("image worker delivery", () => {
  const ORIGIN = "https://sandbox.test";
  const BASE = "/host/image/";

  /**
   * A reporter whose `boot.json` answers come from `answers` by version, in order (the last
   * repeats), and whose waits are recorded and pass at once unless `gate` holds them.
   */
  function reporter(answers: Map<string, (number | Error)[]>, gate?: Promise<void>) {
    const requests: [string, RequestInit | undefined][] = [];
    const retired: string[] = [];
    const waits: number[] = [];
    const report = retiredImageReporter({
      bootUrl: (version: string) => new URL(`${BASE}${version}/boot.json`, ORIGIN),
      fetch: async (url: URL, init?: RequestInit) => {
        requests.push([url.href, init]);
        const queue = answers.get(url.pathname.split("/")[3]!)!;
        const answer = queue.length > 1 ? queue.shift()! : queue[0]!;
        if (answer instanceof Error) throw answer;
        return new Response(null, { status: answer });
      },
      wait: async (ms: number) => {
        waits.push(ms);
        await gate;
      },
      notify: (version: string) => void retired.push(version),
    });
    return { report, requests, retired, waits };
  }

  // After a redeploy the site serves only the new image, so a tab running the old one gets 404 for
  // each file it fetches late. Only the image's own `boot.json` missing says the version is gone,
  // and only once it stays missing past a rollout: a request can reach a Worker version that does
  // not have the image yet.
  it("reports an image version retired once, when its boot.json stays unserved", async () => {
    const { report, requests, retired, waits } = reporter(
      new Map<string, (number | Error)[]>([
        [VERSION, [404]],
        ["b".repeat(64), [200]],
        ["c".repeat(64), [new TypeError("Failed to fetch")]],
      ]),
    );
    for (const version of [VERSION, "b".repeat(64), "c".repeat(64)]) await report(version);
    await report(VERSION);
    expect(retired).toEqual([VERSION]);
    expect(waits).toEqual([IMAGE_RETIRED_CONFIRM_MS]);
    expect(requests).toHaveLength(4);
    expect(requests[0]).toEqual([`${ORIGIN}${BASE}${VERSION}/boot.json`, { cache: "no-store" }]);
    expect(requests[1]).toEqual(requests[0]);
  });

  it("reports nothing for a boot.json that answers again within the rollout window", async () => {
    const { report, retired, requests } = reporter(new Map([[VERSION, [404, 200]]]));
    await report(VERSION);
    expect(retired).toEqual([]);
    expect(requests).toHaveLength(2);
    // A later 404 checks again.
    await report(VERSION);
    expect(requests).toHaveLength(3);
  });

  it("checks a version once while its check waits", async () => {
    let open!: () => void;
    const { report, retired, requests } = reporter(
      new Map([[VERSION, [404]]]),
      new Promise((resolve) => {
        open = resolve;
      }),
    );
    const first = report(VERSION);
    const second = report(VERSION);
    open();
    await Promise.all([first, second]);
    expect(requests).toHaveLength(2);
    expect(retired).toEqual([VERSION]);
  });

  it("waits out the page's reloads for a rollout before it confirms", () => {
    const reloads = IMAGE_RELOAD_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
    expect(IMAGE_RETIRED_CONFIRM_MS).toBeGreaterThan(reloads);
  });

  it("serves ready boot bytes and loads a late pack once", async () => {
    const input = fixture(
      new Map([
        ["providers/oxide-worker.mjs", Buffer.from("worker")],
        ["providers/pi.js", Buffer.from("pi")],
      ]),
    );
    input.boot.packs[1]!.late = "agent";
    const server = imageFileServer({
      origin: ORIGIN,
      imageBase: BASE,
      readBoot: async () => input.bytes(),
      readPack: servedPacks(input.read, decompress),
      readyFile: async (_version: string, path: string) =>
        path === "providers/oxide-worker.mjs" ? new Uint8Array(input.contents.get(path)!) : null,
    });
    expect(await server.file(VERSION, "providers/oxide-worker.mjs")).toEqual(
      new Uint8Array(input.contents.get("providers/oxide-worker.mjs")!),
    );
    expect(input.reads).toEqual([]);
    expect(await server.file(VERSION, "providers/pi.js")).toEqual(
      new Uint8Array(input.contents.get("providers/pi.js")!),
    );
    expect(await server.file(VERSION, "providers/pi.js")).toEqual(
      new Uint8Array(input.contents.get("providers/pi.js")!),
    );
    expect(input.reads.filter((path) => path === input.boot.packs[1]!.path)).toHaveLength(1);
    expect(await server.file(VERSION, "not/in/image.js")).toBeUndefined();
    expect(input.reads).toEqual([input.boot.packs[1]!.path]);
  });

  it("reads only the late group that holds a path", async () => {
    const wasm = "node_modules/@electric-sql/pglite/dist/pglite.wasm";
    const input = fixture(
      new Map([
        ["karst/dist/bin.js", Buffer.from("bin")],
        ["providers/pi.js", Buffer.from("pi")],
        [wasm, Buffer.from("pglite")],
      ]),
    );
    const [boot, agent, pglite] = input.boot.packs;
    agent!.late = "agent";
    pglite!.late = "pglite";
    const server = imageFileServer({
      origin: ORIGIN,
      imageBase: BASE,
      readBoot: async () => input.bytes(),
      readPack: servedPacks(input.read, decompress),
      readyFile: async () => null,
    });
    expect(await server.file(VERSION, wasm)).toEqual(new Uint8Array(input.contents.get(wasm)!));
    expect(input.reads).toEqual([pglite!.path]);
    expect(await server.file(VERSION, "not/in/image.js")).toBeUndefined();
    expect(input.reads).toEqual([pglite!.path, agent!.path]);
    // A worker that outlived the page's ready files still reads boot packs.
    const detached = imageFileServer({
      origin: ORIGIN,
      imageBase: BASE,
      readBoot: async () => input.bytes(),
      readPack: servedPacks(input.read, decompress),
    });
    input.reads.length = 0;
    expect(await detached.file(VERSION, wasm)).toEqual(new Uint8Array(input.contents.get(wasm)!));
    expect(input.reads).toEqual([boot!.path, pglite!.path]);
    expect(input.reads).not.toContain(agent!.path);
  });

  it("uses versioned pack keys and parses only versioned worker paths", () => {
    expect(imagePackKey(ORIGIN, BASE, VERSION, "packs/0.pack")).toBe(
      `${ORIGIN}/host/image/${VERSION}/packs/0.pack`,
    );
    expect(
      imageRequestPath(
        `/host/image-v/${VERSION}/node_modules/%40electric-sql/pglite/dist/pglite.wasm`,
      ),
    ).toEqual({
      imageVersion: VERSION,
      path: "node_modules/@electric-sql/pglite/dist/pglite.wasm",
    });
    expect(imageRequestPath("/host/image/karst/dist/bin.js")).toBeUndefined();
    expect(runtimeImageBase(VERSION, BASE, ORIGIN).href).toBe(`${ORIGIN}/host/image/${VERSION}/`);
  });

  it("tells the filesystem route's raw and module forms apart by the first segment's `~`", () => {
    const thread = `~${"0f".repeat(16)}`;
    expect(THREAD_KEY.test(thread)).toBe(true);
    // Raw form: any first segment not starting with `~`.
    expect(fsRequestPath("/host/image-v/fs/page%201/workspace/a%20b.js")).toEqual({
      clientId: "page 1",
      path: "/workspace/a b.js",
    });
    expect(fsRequestPath("/host/image-v/fs/page/esm/workspace/a.js")).toEqual({
      clientId: "page",
      path: "/esm/workspace/a.js",
    });
    expect(fsRequestPath("/host/image-v/fs/page/workspace/~x/a.js")).toEqual({
      clientId: "page",
      path: "/workspace/~x/a.js",
    });
    // Module form: a thread key, then a kind, then the absolute path (the query is the URL's search).
    for (const kind of ["esm", "cjs", "json"]) {
      expect(
        fsRequestPath(`/host/image-v/fs/page/${thread}/${kind}/workspace/node_modules/%40s/x/a.js`),
      ).toEqual({ clientId: "page", thread, kind, path: "/workspace/node_modules/@s/x/a.js" });
    }
    // An error module: its decimal id, one segment, and nothing else.
    expect(fsRequestPath(`/host/image-v/fs/page/${thread}/error/0`)).toEqual({
      clientId: "page",
      thread,
      kind: "error",
      path: "/0",
    });
    expect(fsRequestPath(`/host/image-v/fs/page/${thread}/error/207`)).toEqual({
      clientId: "page",
      thread,
      kind: "error",
      path: "/207",
    });
    // Decoded before it is told apart, so an escaped `~` is the module form too.
    expect(fsRequestPath(`/host/image-v/fs/page/%7E${thread.slice(1)}/esm/a.js`)).toMatchObject({
      thread,
      path: "/a.js",
    });
    // A `~` segment that is not a thread key and kind names nothing: never read as a raw path.
    for (const rest of [
      "~x/esm/a.js",
      `${thread.toUpperCase()}/esm/a.js`,
      `${thread}/mjs/a.js`,
      `${thread}/esm`,
      `~${"0".repeat(31)}/esm/a.js`,
      `${thread}/esm/%E0%A4%A.js`,
      `${thread}/error`,
      `${thread}/error/`,
      `${thread}/error/01`,
      `${thread}/error/x`,
      `${thread}/error/1/2`,
      `${thread}/error/-1`,
    ]) {
      expect(fsRequestPath(`/host/image-v/fs/page/${rest}`)).toBeUndefined();
    }
  });

  it("coalesces late file and whole-pack consumers", async () => {
    const input = fixture(new Map([["providers/pi.js", Buffer.from("pi")]]));
    const pack = input.boot.packs[0]!;
    pack.late = "agent";
    let decodes = 0;
    const server = imageFileServer({
      origin: ORIGIN,
      imageBase: BASE,
      readBoot: async () => input.bytes(),
      readPack: servedPacks(input.read, (bytes) => {
        decodes += 1;
        return decompress(bytes);
      }),
      readyFile: async () => null,
    });
    const [file, raw] = await Promise.all([
      server.file(VERSION, "providers/pi.js"),
      server.rawPack(VERSION, pack.path),
    ]);
    expect(file).toEqual(new Uint8Array(input.contents.get("providers/pi.js")!));
    expect(file!.buffer).toBe(raw!.buffer);
    expect(await server.rawPack(VERSION, pack.path)).toBe(raw);
    expect(await server.file(VERSION, "providers/pi.js")).toBe(file);
    expect(await server.rawPack(VERSION, "packs/missing.pack")).toBeUndefined();
    expect(input.reads).toEqual([pack.path]);
    expect(decodes).toBe(1);
  });
});

describe("explicit existing measurement image", () => {
  it("selects the given boot and checks all prepared pack sizes without rebuilding", async () => {
    const dir = await mkdtemp(join(tmpdir(), "karst-measurement-image-"));
    try {
      const input = fixture();
      const boot = { ...input.boot, pins: {} };
      await mkdir(join(dir, "packs"));
      await writeFile(join(dir, "boot.json"), JSON.stringify(boot));
      for (const [path, bytes] of input.served) await writeFile(join(dir, path), bytes);
      expect(await existingImage(dir)).toEqual({ dir, boot });
      await writeFile(join(dir, input.boot.packs[0]!.path), Buffer.from("resized"));
      await expect(existingImage(dir)).rejects.toThrow(/resized/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses missing or malformed boot and missing pack files before browser launch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "karst-measurement-image-"));
    try {
      await expect(existingImage(dir)).rejects.toThrow(/ENOENT/u);
      await writeFile(join(dir, "boot.json"), "{");
      await expect(existingImage(dir)).rejects.toThrow();
      await writeFile(
        join(dir, "boot.json"),
        JSON.stringify({ ...fixture().boot, version: "bad", pins: {} }),
      );
      await expect(existingImage(dir)).rejects.toMatchObject({
        code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      });
      await writeFile(join(dir, "boot.json"), JSON.stringify({ ...fixture().boot, pins: {} }));
      await expect(existingImage(dir)).rejects.toThrow(/ENOENT/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
