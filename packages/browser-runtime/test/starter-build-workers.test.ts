import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { browserImageUrl } from "@karst/os/browser-profile";
import { installStarterBuildWorkers } from "../src/starter-build-workers.js";

it("runs image and blob compiler workers on Node, including shared memory and local WASM fetches", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-starter-workers-"));
  const version = "ab".repeat(32);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "self");
  const close = installStarterBuildWorkers({
    bootConfigPath: join(root, "boot.json"),
    imageVersion: version,
  });
  try {
    expect(self.crypto).toBe(globalThis.crypto);
    await mkdir(join(root, "workers"));
    await writeFile(join(root, "workers/input.wasm"), new Uint8Array([0, 97, 115, 109]));
    const source = `self.onmessage = async ({ data }) => {
      const bytes = await fetch('${browserImageUrl({ imageVersion: version }, "workers/input.wasm", "https://starter.invalid/")}').then(r => r.arrayBuffer());
      Atomics.store(new Int32Array(data), 0, bytes.byteLength);
      postMessage({ bytes: [...new Uint8Array(bytes)], browser: typeof process === 'undefined' });
    };`;
    await writeFile(join(root, "workers/worker.mjs"), source);
    for (const address of [
      browserImageUrl({ imageVersion: version }, "workers/worker.mjs", "https://starter.invalid/"),
      URL.createObjectURL(new Blob([source])),
    ]) {
      const worker = new self.Worker(address, { type: "module" });
      try {
        const shared = new SharedArrayBuffer(4);
        const message = new Promise((resolve) =>
          worker.addEventListener("message", (event) => resolve(event.data)),
        );
        worker.postMessage(shared);
        expect(await message).toEqual({ bytes: [0, 97, 115, 109], browser: true });
        expect(Atomics.load(new Int32Array(shared), 0)).toBe(4);
      } finally {
        worker.terminate();
        if (address.startsWith("blob:")) URL.revokeObjectURL(address);
      }
    }
    expect(() => new self.Worker("https://starter.invalid/host/image/other/worker.mjs")).toThrow(
      "selected image",
    );
  } finally {
    await close();
    await rm(root, { recursive: true, force: true });
  }
  expect(Object.getOwnPropertyDescriptor(globalThis, "self")).toEqual(previous);
});
