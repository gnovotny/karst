// The browser folder Worker with a storage quota (`?budget=<bytes>`): from its start, OPFS files in this
// Worker may grow by `budget` bytes in total, then a write or truncate that grows a file throws
// Chrome's quota error (QuotaExceededError).
import "/host/folders-worker.js";

const quota = { budget: Number(new URL(import.meta.url).searchParams.get("budget")) };
const proto = globalThis.FileSystemSyncAccessHandle.prototype;
const { write, truncate } = proto;
const charge = (growth) => {
  if (growth <= 0) return;
  if (growth > quota.budget)
    throw new DOMException("mocked storage quota exceeded", "QuotaExceededError");
  quota.budget -= growth;
};
proto.write = function (data, options) {
  charge((options?.at ?? this.getSize()) + data.byteLength - this.getSize());
  return write.call(this, data, options);
};
proto.truncate = function (size) {
  charge(size - this.getSize());
  truncate.call(this, size);
};
