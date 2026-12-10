/** Serves the browser folder protocol on `scope` (the folder Worker's global, or a test's fake). */
export function serveFolders(
  scope: {
    onmessage: ((event: { data: unknown }) => void) | null;
    postMessage(data: unknown, transfer?: Transferable[]): void;
  },
  options?: { storage?: () => Promise<FileSystemDirectoryHandle>; locks?: LockManager },
): void;
