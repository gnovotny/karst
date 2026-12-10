// Names what one OPFS call does to a SQLite store, so an interposer can pick one call of one VFS path.
// `opfs-sahpool` keeps each logical file in a randomly named slot whose 4 KiB header names the file, and
// it opens and "deletes" a file by rewriting that header (`setAssociatedPath`): the path and flags at
// offset 0, the digest at 516, a flush, and on delete a truncate back to the header.
//
//   <file>:write  :flush  :read  :getSize  :truncate      what `xWrite`, `xSync`, `xRead`, ... call
//   <file>:open-header  :open-digest  :open-flush         `xOpen` creating the file
//   <file>:delete-header  :delete-digest  :delete-flush  :delete-truncate    `xDelete`
//   wal:header                           the WAL header, written with the first frame of an empty WAL
//   wal:commit-header  :commit-page      the commit frame: its 24-byte header, then its page
//
// <file> is `database`, `wal`, or `free` for a slot that holds nothing.
const FILES = {
  "": "free",
  "/data.sqlite": "database",
  "/data.sqlite-wal": "wal",
};
const HEADER_DATA_OFFSET = 4096;
const HEADER_PATH_BYTES = 512;
const WAL_HEADER_BYTES = 32;
const WAL_FRAME_HEADER_BYTES = 24;

const pathIn = (bytes) => new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)));
/** A frame header's second word is the database size after a commit, and zero in any other frame. */
const commitsFrame = (data) =>
  data.byteLength === WAL_FRAME_HEADER_BYTES &&
  new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(4) !== 0;
const slots = new WeakMap();

function slotOf(handle, read) {
  let slot = slots.get(handle);
  if (slot === undefined) {
    const header = new Uint8Array(HEADER_PATH_BYTES);
    read.call(handle, header, { at: 0 });
    slot = { path: pathIn(header), rewriting: undefined };
    slots.set(handle, slot);
  }
  return slot;
}

/** `read` is the unwrapped `FileSystemSyncAccessHandle.prototype.read`. Called for every call, in order. */
export function poolStage(handle, operation, [data, options], read) {
  const slot = slotOf(handle, read);
  const file = FILES[slot.path] ?? slot.path;
  const stage = (name) => `${FILES[slot.path] ?? slot.path}:${name}`;
  if (operation === "write" && options?.at === 0) {
    const path = pathIn(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    slot.rewriting = path === "" ? "delete" : "open";
    if (path !== "") slot.path = path;
    return stage(`${slot.rewriting}-header`);
  }
  if (operation === "write" && options?.at < HEADER_DATA_OFFSET) {
    return stage(`${slot.rewriting}-digest`);
  }
  if (file === "wal" && operation === "write") {
    if (slot.rewriting === "commit") {
      slot.rewriting = undefined;
      return stage("commit-page");
    }
    if (options?.at === HEADER_DATA_OFFSET && data.byteLength === WAL_HEADER_BYTES) {
      return stage("header");
    }
    if (commitsFrame(data)) {
      slot.rewriting = "commit";
      return stage("commit-header");
    }
  }
  if (operation === "flush" && slot.rewriting !== undefined) {
    const name = stage(`${slot.rewriting}-flush`);
    if (slot.rewriting !== "delete") slot.rewriting = undefined;
    return name;
  }
  if (operation === "truncate" && slot.rewriting === "delete") {
    const name = stage("delete-truncate");
    slot.rewriting = undefined;
    slot.path = "";
    return name;
  }
  return stage(operation);
}
