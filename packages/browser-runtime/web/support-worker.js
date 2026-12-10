// Support check probe (support.js): OPFS synchronous access handles are exposed only to dedicated
// Workers. Firefox private windows expose the API but refuse to open the storage root.
// Open the root without creating or changing any files before reporting support.
let syncAccessHandle = false;
try {
  if (
    typeof FileSystemFileHandle === "function" &&
    typeof FileSystemFileHandle.prototype.createSyncAccessHandle === "function" &&
    typeof navigator.storage?.getDirectory === "function"
  ) {
    await navigator.storage.getDirectory();
    syncAccessHandle = true;
  }
} catch {
  /* Storage can be blocked even when its APIs are present. */
}
postMessage({ syncAccessHandle });
