import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canonicalDigest,
  canonicalJson,
  decodeAtomicEnvelope,
  encodeAtomicEnvelope,
  FsAtomicEnvelopeStore,
  FsSlottedEnvelopeStore,
  nodeAtomicFileSystem,
  slotCodec,
  type AtomicEnvelopeCodec,
  type AtomicFileSystem,
} from "../src/atomic-store.js";

const codec: AtomicEnvelopeCodec<{ value: string }> = {
  format: 1,
  kind: "atomic-publication-proof",
  maxBytes: 1024,
  own(value) {
    if (
      typeof value !== "object" ||
      value === null ||
      !("value" in value) ||
      typeof value.value !== "string" ||
      Object.keys(value).length !== 1
    )
      throw new TypeError("invalid record");
    return Object.freeze({ value: value.value });
  },
};

it("publishes a complete Node record once and preserves it on a second create", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-atomic-"));
  try {
    const store = new FsAtomicEnvelopeStore(join(root, "state.json"), codec);
    expect(await store.createNew({ value: "first" })).toMatchObject({ kind: "created" });
    expect(await store.createNew({ value: "second" })).toEqual({ kind: "exists" });
    expect(await store.read()).toEqual({ value: "first" });
    expect(await readdir(root)).toEqual(["state.json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps a published record when the selected port consumes the temporary file", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-atomic-move-"));
  try {
    const store = new FsAtomicEnvelopeStore(join(root, "state.json"), codec, {
      fileSystem: {
        ...nodeAtomicFileSystem,
        async publishNoReplace(from, to) {
          await rename(from, to);
          return "moved";
        },
        async unlink() {
          throw new Error("a consumed temporary file must not be unlinked");
        },
      },
    });
    expect(await store.createNew({ value: "complete" })).toMatchObject({ kind: "created" });
    expect(await store.read()).toEqual({ value: "complete" });
    expect(await readdir(root)).toEqual(["state.json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses the same strict envelope decoder for filesystem and browser durable records", () => {
  const bytes = encodeAtomicEnvelope({ value: "first" }, codec);
  expect(decodeAtomicEnvelope(bytes, codec)).toEqual({ value: "first" });
  const text = new TextDecoder().decode(bytes);
  const encode = (text: string) => new TextEncoder().encode(text);
  for (const changed of [
    text.replace("first", "other"),
    text.trimEnd(),
    ` ${text}`,
    text.replace('"format":1', '"format":1,"format":1'),
    text.replace('"value":"first"', '"value":"first","value":"first"'),
    text.replace('"format":1', '"extra":true,"format":1'),
  ]) {
    expect(() => decodeAtomicEnvelope(encode(changed), codec)).toThrow();
  }
  expect(() => decodeAtomicEnvelope(new Uint8Array([255, 10]), codec)).toThrow(/UTF-8/);
  expect(() => decodeAtomicEnvelope(new Uint8Array(1025), codec)).toThrow(/exceed/);
});

it("preserves canonical envelope bytes and the complete payload checksum", () => {
  const payload = { value: 'tab\tquote"slash\\line\n😀' };
  const projection = { format: codec.format, kind: codec.kind, payload };
  const checksum = canonicalDigest(projection);
  const expected = `${canonicalJson({ ...projection, checksum })}\n`;
  const bytes = encodeAtomicEnvelope(payload, codec);
  expect(new TextDecoder().decode(bytes)).toBe(expected);
  expect(decodeAtomicEnvelope(bytes, codec)).toEqual(payload);
  expect(encodeAtomicEnvelope(decodeAtomicEnvelope(bytes, codec), codec)).toEqual(bytes);
  const wrongChecksum = canonicalDigest({ ...projection, payload: { value: "different" } });
  expect(() =>
    decodeAtomicEnvelope(
      new TextEncoder().encode(expected.replace(checksum, wrongChecksum)),
      codec,
    ),
  ).toThrow(/checksum does not match/);
});

it.each(["raw", "owned"] as const)(
  "refuses normalized raw payload bytes with the %s payload checksum",
  (checksumTarget) => {
    const normalizingCodec: AtomicEnvelopeCodec<{ value: string }> = {
      ...codec,
      own(value) {
        return Object.freeze({ value: codec.own(value).value.trim() });
      },
    };
    const payload = { value: " first " };
    const projection = { format: codec.format, kind: codec.kind, payload };
    const checksum = canonicalDigest({
      ...projection,
      payload: checksumTarget === "raw" ? payload : { value: "first" },
    });
    const bytes = new TextEncoder().encode(`${canonicalJson({ ...projection, checksum })}\n`);
    expect(() => decodeAtomicEnvelope(bytes, normalizingCodec)).toThrow();
    const canonicalBytes = encodeAtomicEnvelope({ value: "first" }, normalizingCodec);
    expect(decodeAtomicEnvelope(canonicalBytes, normalizingCodec)).toEqual({ value: "first" });
  },
);

describe("canonical JSON", () => {
  it("sorts keys and refuses values JSON cannot hold, a sparse array's hole included", () => {
    expect(canonicalJson({ b: [1, { z: null, a: "x" }], a: true })).toBe(
      '{"a":true,"b":[1,{"a":"x","z":null}]}',
    );
    // eslint-disable-next-line no-sparse-arrays
    expect(() => canonicalJson([1, , 3])).toThrow(TypeError);
    expect(() => canonicalJson({ a: undefined })).toThrow(TypeError);
    expect(() => canonicalJson({ n: Number.NaN })).toThrow(TypeError);
  });
});

describe("slotted records", () => {
  async function withSlots(run: (root: string) => Promise<void>) {
    const root = await mkdtemp(join(tmpdir(), "karst-atomic-slots-"));
    try {
      await run(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  /** The slot files' sequences, by file name. */
  const sequences = async (root: string) =>
    Object.fromEntries(
      await Promise.all(
        ["state.0.json", "state.1.json"].map(async (name) => {
          const text = await readFile(join(root, name), "utf8");
          return [name, (JSON.parse(text) as { payload: { sequence: number } }).payload.sequence];
        }),
      ),
    );

  it("writes the slot that does not hold the newest record, with the next sequence", async () => {
    await withSlots(async (root) => {
      const store = new FsSlottedEnvelopeStore(root, "state", codec);
      expect(await store.read()).toBeNull();
      for (const value of ["one", "two", "three"]) await store.replace({ value });
      expect(await sequences(root)).toEqual({ "state.0.json": 3, "state.1.json": 2 });
      expect(await store.read()).toEqual({ value: "three" });
      // A new store reads the newest slot and continues the sequence in the other one.
      const reopened = new FsSlottedEnvelopeStore(root, "state", codec);
      expect(await reopened.read()).toEqual({ value: "three" });
      await reopened.replace({ value: "four" });
      expect(await sequences(root)).toEqual({ "state.0.json": 3, "state.1.json": 4 });
      expect(await new FsSlottedEnvelopeStore(root, "state", codec).read()).toEqual({
        value: "four",
      });
      expect((await readdir(root)).sort()).toEqual(["state.0.json", "state.1.json"]);
    });
  });

  it.each([
    ["torn", (text: string) => text.slice(0, text.length >> 1)],
    ["emptied", () => ""],
    ["corrupt", (text: string) => text.replace("three", "thre3")],
  ])(
    "falls back to the older slot when the newest is %s, and rewrites the bad one next",
    async (_, damage) => {
      await withSlots(async (root) => {
        const store = new FsSlottedEnvelopeStore(root, "state", codec);
        for (const value of ["one", "two", "three"]) await store.replace({ value });
        const newest = join(root, "state.0.json");
        await writeFile(newest, damage(await readFile(newest, "utf8")));
        const reopened = new FsSlottedEnvelopeStore(root, "state", codec);
        expect(await reopened.read()).toEqual({ value: "two" });
        await reopened.replace({ value: "again" });
        expect(await sequences(root)).toEqual({ "state.0.json": 3, "state.1.json": 2 });
        expect(await new FsSlottedEnvelopeStore(root, "state", codec).read()).toEqual({
          value: "again",
        });
      });
    },
  );

  it("refuses slots that hold no valid record", async () => {
    await withSlots(async (root) => {
      const store = new FsSlottedEnvelopeStore(root, "state", codec);
      await store.replace({ value: "one" });
      await writeFile(join(root, "state.0.json"), "{}\n");
      await expect(new FsSlottedEnvelopeStore(root, "state", codec).read()).rejects.toThrow(
        /no slot holds a valid record/,
      );
    });
  });

  /** The node filesystem, with `fail` deciding per slot-file open whether its write or fsync throws. */
  function failing(fail: (path: string) => "write" | "sync" | undefined): AtomicFileSystem {
    return {
      ...nodeAtomicFileSystem,
      async open(path, flags) {
        const handle = await nodeAtomicFileSystem.open(path, flags);
        const failure = flags === "r" ? undefined : fail(path);
        return {
          async writeFile(bytes) {
            if (failure !== "write") return handle.writeFile(bytes);
            // Cut short: half the bytes reach the file.
            await handle.writeFile(bytes.subarray(0, bytes.byteLength >> 1));
            throw new Error("killed during the write");
          },
          async sync() {
            if (failure === "sync") throw Object.assign(new Error("fsync failed"), { code: "EIO" });
            await handle.sync();
          },
          close: () => handle.close(),
        };
      },
    };
  }

  it("leaves no slot when the first write is cut short, so the next open reads empty and writes", async () => {
    await withSlots(async (root) => {
      const killed = new FsSlottedEnvelopeStore(root, "state", codec, {
        fileSystem: failing(() => "write"),
      });
      await expect(killed.replace({ value: "one" })).rejects.toThrow(/write failed/);
      const reopened = new FsSlottedEnvelopeStore(root, "state", codec);
      expect(await reopened.read()).toBeNull();
      await reopened.replace({ value: "one" });
      await reopened.replace({ value: "two" });
      expect(await sequences(root)).toEqual({ "state.0.json": 1, "state.1.json": 2 });
      expect((await readdir(root)).sort()).toEqual(["state.0.json", "state.1.json"]);
    });
  });

  it("writes a slot whose fsync failed again, keeping the other slot's durable record", async () => {
    await withSlots(async (root) => {
      let failSync = false;
      const store = new FsSlottedEnvelopeStore(root, "state", codec, {
        fileSystem: failing(() => (failSync ? "sync" : undefined)),
      });
      for (const value of ["one", "two", "three"]) await store.replace({ value });
      expect(await sequences(root)).toEqual({ "state.0.json": 3, "state.1.json": 2 });
      failSync = true;
      await expect(store.replace({ value: "four" })).rejects.toThrow(/file-fsync failed/);
      failSync = false;
      // Slot 1 reads back sequence 4, which may not be durable; slot 0 keeps sequence 3.
      expect(await sequences(root)).toEqual({ "state.0.json": 3, "state.1.json": 4 });
      await store.replace({ value: "five" });
      expect(await sequences(root)).toEqual({ "state.0.json": 3, "state.1.json": 5 });
      expect(await new FsSlottedEnvelopeStore(root, "state", codec).read()).toEqual({
        value: "five",
      });
    });
  });

  it.each([
    ["another format", { ...codec, format: 2 }, { value: "newer" }, /format 2 is unsupported/],
    ["another kind", { ...codec, kind: "other-kind" }, { value: "newer" }, /kind other-kind/],
    [
      "a payload this codec does not own",
      { ...codec, own: (value: unknown) => value as { value: string } },
      { value: "newer", extra: true },
      /payload is not owned/,
    ],
  ])(
    "refuses an intact newest slot of %s rather than serving the older one",
    async (_, writer, value, refusal) => {
      await withSlots(async (root) => {
        const store = new FsSlottedEnvelopeStore(root, "state", codec);
        for (const each of ["one", "two"]) await store.replace({ value: each });
        await writeFile(
          join(root, "state.0.json"),
          encodeAtomicEnvelope({ sequence: 3, value }, slotCodec(writer)),
        );
        await expect(new FsSlottedEnvelopeStore(root, "state", codec).read()).rejects.toThrow(
          refusal,
        );
      });
    },
  );

  it("fsyncs the directory only for a slot's first write", async () => {
    await withSlots(async (root) => {
      const steps: string[] = [];
      const store = new FsSlottedEnvelopeStore(root, "state", codec, {
        fileSystem: {
          ...nodeAtomicFileSystem,
          async open(path, flags) {
            const handle = await nodeAtomicFileSystem.open(path, flags);
            return {
              writeFile: (bytes) => handle.writeFile(bytes),
              async sync() {
                steps.push(flags === "r" ? "directory-fsync" : "file-fsync");
                await handle.sync();
              },
              close: () => handle.close(),
            };
          },
        },
      });
      for (const value of ["one", "two", "three"]) await store.replace({ value });
      expect(steps).toEqual([
        "file-fsync",
        "directory-fsync",
        "file-fsync",
        "directory-fsync",
        "file-fsync",
      ]);
    });
  });
});
