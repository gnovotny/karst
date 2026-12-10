/** Int32 slot 0: who moves next. */
export const SHARED_STATE = 0;
/** Int32 slot 1: the whole answer's length in bytes. */
export const SHARED_TOTAL = 1;
/** Int32 slot 2: the length of the chunk now in the data region. */
export const SHARED_CHUNK = 2;
/**
 * Int32 slot 3: how many times the filesystem has changed in a way that can alter what a
 * `node_modules` path is (Karst patch). The page counts each change before the changing call
 * answers; the worker's resolver drops its listing mirror when the count moves (guest/module/resolve.ts).
 */
export const SHARED_GENERATION = 3;

/** Nothing outstanding. */
export const SHARED_IDLE = 0;
/** The worker is parked, waiting for the page. */
export const SHARED_WAIT = 1;
/** The page wrote a chunk and is waiting for the worker to take it. */
export const SHARED_READY = 2;

/** Bytes before the data region: the Int32 control slots. */
export const SHARED_HEADER_BYTES = 16;
/** Bytes per chunk. */
export const SHARED_DATA_BYTES = 4 * 1024 * 1024;

/** Worker → page over the sync port, once: the buffer. Then one `op` per blocking call. */
export type SharedSyncMessage =
  | { t: "buffer"; buffer: SharedArrayBuffer }
  | { t: "op"; frame: ArrayBuffer };
