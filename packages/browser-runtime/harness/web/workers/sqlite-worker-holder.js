// A second context on a SQLite store, with its access handles and without its Web Lock: what a Worker
// the browser has not finished tearing down leaves behind. It holds the slot of one logical file; the
// store's own opener then meets `NoModificationAllowedError` from a free lock.
const HEADER_PATH_BYTES = 512;
let held;

async function hold(storeName, path) {
  const root = await navigator.storage.getDirectory();
  const store = await root.getDirectoryHandle(storeName);
  const opaque = await store.getDirectoryHandle(".opaque");
  for await (const [, entry] of opaque) {
    const handle = await entry.createSyncAccessHandle();
    const header = new Uint8Array(HEADER_PATH_BYTES);
    handle.read(header, { at: 0 });
    if (new TextDecoder().decode(header.subarray(0, header.indexOf(0))) === path) {
      held = handle;
      return;
    }
    handle.close();
  }
  throw new Error(`no slot holds ${path}`);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.cmd === "hold") await hold(data.storeName, data.path);
    if (data.cmd === "release") held.close();
    self.postMessage({ ok: true, cmd: data.cmd });
  } catch (error) {
    self.postMessage({ ok: false, cmd: data.cmd, error: String(error?.message ?? error) });
  }
};
